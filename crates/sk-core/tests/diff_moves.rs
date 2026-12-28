//! Moved and renamed items in a comparison (sk_core::diff::moves): a small disk that gives out
//! file numbers as the file systems do, changed step by step; what the comparison says is checked
//! against what was done.

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};

use sk_core::diff::{
    ChangeTree, CompareOptions, DOMINANT, DiffTree, Direction, Evidence, MINOR, Move, MoveKind,
    MoveScope, Status, compare_with,
};
use sk_store::testing::{Rng, check_invariants};
use sk_store::{Entry, EntryBatch, Flags, Kind, NodeId, Nodes, Store, StoreOptions, Times};

// --------------------------------------------------------------------------- a disk

/// What a scan knows of a file's identity.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Ids {
    /// NTFS, folder by folder: record number and reuse count; creation times
    Full,
    /// NTFS from the $MFT (and macOS): the number and the creation time
    Record,
    /// Linux: the inode number, no creation time
    Inode,
    /// ReFS and Btrfs on Windows: the files' numbers, none for folders; creation times
    FilesOnly,
    /// old snapshots, file systems without lasting numbers
    Nothing,
}

const ALL_IDS: [Ids; 5] = [
    Ids::Full,
    Ids::Record,
    Ids::Inode,
    Ids::FilesOnly,
    Ids::Nothing,
];

#[derive(Clone, Debug)]
struct Item {
    /// who it is, whatever its number: what the comparison must not get wrong
    uid: u64,
    record: u64,
    count: u16,
    dir: bool,
    size: i64,
    made: u32,
    written: u32,
}

/// Paths (`a/b/c`) and what is there. Two paths with one `uid` are hard links.
#[derive(Clone)]
struct Disk {
    items: BTreeMap<String, Item>,
    /// numbers to give out again, the last one freed first, as ext4 and NTFS like to
    free: Vec<(u64, u16)>,
    next: u64,
    uids: u64,
    clock: u32,
}

impl Disk {
    fn new() -> Disk {
        Disk {
            items: BTreeMap::new(),
            free: Vec::new(),
            next: 100,
            uids: 0,
            clock: 1_700_000_000,
        }
    }

    fn tick(&mut self) -> u32 {
        self.clock += 10;
        self.clock
    }

    fn add(&mut self, path: &str, dir: bool, size: i64) {
        assert!(!self.items.contains_key(path), "{path} is there");
        if let Some((up, _)) = path.rsplit_once('/')
            && !self.items.contains_key(up)
        {
            self.add(up, true, 0);
        }
        let (record, count) = match self.free.pop() {
            Some((r, c)) => (r, c + 1),
            None => {
                self.next += 1;
                (self.next, 1)
            }
        };
        self.uids += 1;
        let now = self.tick();
        let item = Item {
            uid: self.uids,
            record,
            count,
            dir,
            size,
            made: now,
            written: now,
        };
        self.items.insert(path.to_owned(), item);
    }

    fn file(&mut self, path: &str, size: i64) -> &mut Disk {
        self.add(path, false, size);
        self
    }

    /// A folder of `n` files, each of its own size.
    fn folder(&mut self, path: &str, n: usize, size: i64) -> &mut Disk {
        for i in 0..n {
            self.file(&format!("{path}/f{i:03}.bin"), size + i as i64);
        }
        self
    }

    fn below(&self, path: &str) -> Vec<String> {
        let inside = format!("{path}/");
        let all = self.items.keys();
        all.filter(|k| *k == path || k.starts_with(&inside))
            .cloned()
            .collect()
    }

    fn delete(&mut self, path: &str) -> &mut Disk {
        for p in self.below(path) {
            let gone = self.items.remove(&p).unwrap();
            if !self.items.values().any(|i| i.uid == gone.uid) {
                self.free.push((gone.record, gone.count));
            }
        }
        self
    }

    /// Moves or renames: everything stays what it is.
    fn mv(&mut self, from: &str, to: &str) -> &mut Disk {
        assert!(!self.items.contains_key(to), "{to} is there");
        if let Some((up, _)) = to.rsplit_once('/')
            && !self.items.contains_key(up)
        {
            self.add(up, true, 0);
        }
        for p in self.below(from) {
            let item = self.items.remove(&p).unwrap();
            self.items.insert(format!("{to}{}", &p[from.len()..]), item);
        }
        self
    }

    /// Copies, the modified times kept: new files.
    fn copy(&mut self, from: &str, to: &str) -> &mut Disk {
        for p in self.below(from) {
            let was = self.items[&p].clone();
            let at = format!("{to}{}", &p[from.len()..]);
            self.add(&at, was.dir, was.size);
            self.items.get_mut(&at).unwrap().written = was.written;
        }
        self
    }

    fn write(&mut self, path: &str, size: i64) -> &mut Disk {
        let now = self.tick();
        let uid = self.items[path].uid;
        for i in self.items.values_mut().filter(|i| i.uid == uid) {
            (i.size, i.written) = (size, now);
        }
        self
    }

    /// Writes anew and puts it in the place of the old one, as editors do.
    fn save(&mut self, path: &str, size: i64) -> &mut Disk {
        self.file(&format!("{path}.tmp"), size);
        self.delete(path);
        self.mv(&format!("{path}.tmp"), path)
    }

    fn link(&mut self, path: &str, to: &str) -> &mut Disk {
        let item = self.items[path].clone();
        if let Some((up, _)) = to.rsplit_once('/')
            && !self.items.contains_key(up)
        {
            self.add(up, true, 0);
        }
        self.items.insert(to.to_owned(), item);
        self
    }

    /// Two items swap their names.
    fn swap(&mut self, a: &str, b: &str) -> &mut Disk {
        self.mv(a, "tmp-swap").mv(b, a).mv("tmp-swap", b)
    }

    /// A scan of it (the first path of a hard-linked file counts).
    fn scan(&self, ids: Ids) -> Store {
        self.scan_at(ids, "/r", 0)
    }

    fn scan_at(&self, ids: Ids, root: &str, folder_blocks: i64) -> Store {
        let mut links: HashMap<u64, Vec<&String>> = HashMap::new();
        for (p, i) in self.items.iter().filter(|(_, i)| !i.dir) {
            links.entry(i.uid).or_default().push(p);
        }
        let mut kids: HashMap<&str, Vec<(&String, &Item)>> = HashMap::new();
        for (p, i) in &self.items {
            let up = p.rsplit_once('/').map_or("", |x| x.0);
            kids.entry(up).or_default().push((p, i));
        }
        let store = Store::new();
        {
            let mut app = store.appender();
            let r = app
                .add_root(root.as_bytes(), Kind::Dir, Flags::PENDING, Times::default())
                .unwrap();
            let mut todo: VecDeque<(NodeId, &str)> = VecDeque::from([(r, "")]);
            while let Some((node, path)) = todo.pop_front() {
                let mut batch = EntryBatch::new();
                let list = kids.get(path).cloned().unwrap_or_default();
                for (p, i) in &list {
                    let name = p.rsplit_once('/').map_or(p.as_str(), |x| x.1);
                    let names = links.get(&i.uid).filter(|_| !i.dir);
                    let first = names.is_none_or(|n| *n.iter().min_by_key(|x| *x).unwrap() == *p);
                    let ino = match ids {
                        Ids::Nothing => 0,
                        Ids::FilesOnly if i.dir => 0,
                        Ids::Full => u64::from(i.count) << 48 | i.record,
                        _ => i.record,
                    };
                    let dated = !matches!(ids, Ids::Inode | Ids::Nothing);
                    batch.push(Entry {
                        kind: if i.dir { Kind::Dir } else { Kind::File },
                        size: if i.dir { 0 } else { i.size },
                        alloc: if i.dir { folder_blocks } else { i.size },
                        flags: if first {
                            Flags::NONE
                        } else {
                            Flags::HARDLINK_DUP
                        },
                        nlink: names.map_or(1, |n| n.len() as u16),
                        mtime: i.written,
                        ctime: if dated { i.made } else { 0 },
                        ino,
                        ..Entry::new(name.as_bytes(), Kind::File)
                    });
                }
                let first = app.ingest_listing(node, &batch).unwrap();
                for (k, (p, i)) in list.iter().enumerate() {
                    if i.dir {
                        todo.push_back((first + k as NodeId, p));
                    }
                }
            }
        }
        store
    }
}

// --------------------------------------------------------------------------- comparing

fn compare(base: &Store, target: &Store, moves: MoveScope) -> DiffTree {
    let (b, t) = (base.read(), target.read());
    compare_with(
        &b,
        &t,
        CompareOptions {
            fold_case: Some(false),
            moves,
            ..CompareOptions::default()
        },
    )
    .unwrap()
}

/// `a/b` of a union row.
fn at(nodes: &Nodes, node: NodeId) -> String {
    let p = nodes.path_printable(node).replace('\\', "/");
    p.trim_start_matches("/r")
        .trim_start_matches('/')
        .to_owned()
}

/// What must hold of any comparison: the sums, both ends of every pair, the shape of the tree.
fn check(d: &DiffTree) {
    let s = d.store.read();
    let n = s.len();
    check_invariants(&s).unwrap();
    let (mut into, mut away) = (vec![0i64; n], vec![0i64; n]);
    if !d.moved.is_empty() {
        assert_eq!(d.moved.len(), n);
    }
    // as it counts toward its folder; both ends of a pair are in one tree only
    let own = |u: NodeId| match s.flags(u).intersects(Flags::HARDLINK_DUP) {
        true => 0,
        false => s.alloc(u),
    };
    let mut seen = HashSet::new();
    for (i, p) in d.pairs.iter().enumerate() {
        assert_eq!(d.status[p.from as usize], Status::Removed);
        assert_eq!(d.status[p.to as usize], Status::Added);
        assert_eq!(d.moved[p.from as usize], i as i32);
        assert_eq!(d.moved[p.to as usize], i as i32);
        assert_eq!(s.is_dir(p.from), s.is_dir(p.to));
        assert!(
            seen.insert(p.from) && seen.insert(p.to),
            "a row is one end once"
        );
        let kept = own(p.from).min(own(p.to));
        // a folder's own blocks count toward the folder it is in
        let place = |u: NodeId| match s.is_dir(u) {
            true => s.parent(u) as usize,
            false => u as usize,
        };
        away[place(p.from)] += kept;
        into[place(p.to)] += kept;
        assert_eq!(d.moved_with(p.from).unwrap().0, p.to);
        assert_eq!(d.moved_with(p.to).unwrap().0, p.from);
    }
    assert_eq!(
        d.moved.iter().filter(|&&m| m >= 0).count(),
        2 * d.pairs.len()
    );
    for u in (1..n).rev() {
        let up = s.parent(u as NodeId) as usize;
        into[up] += into[u];
        away[up] += away[u];
    }
    for u in 0..n {
        assert_eq!(d.delta[u], d.target_alloc[u] - d.base_alloc[u]);
        assert_eq!(
            d.delta[u],
            d.grow[u] - d.shrink[u] + into[u] - away[u],
            "{}",
            at(&s, u as NodeId)
        );
        assert!(d.grow[u] >= 0 && d.shrink[u] >= 0);
    }
    // nothing comes from nothing: what moved away is what moved in
    assert_eq!(into[0], away[0]);
    assert_eq!(d.delta[0], d.grow[0] - d.shrink[0]);
    let mut first = 0;
    for m in &d.moves {
        assert_eq!(m.first, first);
        let end = d.moves.iter().map(|x| x.first).find(|&f| f > first);
        let end = end.unwrap_or(d.pairs.len() as u32);
        let mine = &d.pairs[first as usize..end as usize];
        let files = mine.iter().filter(|p| !s.is_dir(p.from)).count() as u64;
        assert_eq!(files, m.files);
        assert!(m.known >= 1 && m.known <= m.files && m.files <= m.of);
        assert_eq!(m.base_alloc, mine.iter().map(|p| own(p.from)).sum::<i64>());
        assert_eq!(m.target_alloc, mine.iter().map(|p| own(p.to)).sum::<i64>());
        first = end;
    }
    // the change tree says the same
    let c = ChangeTree::of(d, StoreOptions::default()).unwrap();
    let cs = c.diff.store.read();
    check_invariants(&cs).unwrap();
    assert_eq!(c.diff.grow[0], d.grow[0]);
    assert_eq!(c.diff.shrink[0], d.shrink[0]);
    let (out, inn) = c.moved_amounts(None);
    assert_eq!((out[0], inn[0]), (away[0], into[0]));
    for u in 0..cs.len() as NodeId {
        let i = u as usize;
        // the area of a block: everything that changed in it
        assert_eq!(
            cs.effective_size(u).1,
            c.diff.grow[i] + c.diff.shrink[i] + out[i] + inn[i],
            "{}",
            at(&cs, u)
        );
        if let Some((other, m)) = c.diff.moved_with(u) {
            assert_eq!(c.diff.moved_with(other).unwrap().0, u);
            assert!(c.diff.moves.contains(m));
        }
    }
    let paths = |d: &DiffTree, s: &Nodes| -> HashSet<(String, String)> {
        let changed = |p: &&sk_core::diff::MovedPair| {
            d.delta[p.from as usize] != 0 || d.delta[p.to as usize] != 0
        };
        d.pairs
            .iter()
            .filter(changed)
            .map(|p| (at(s, p.from), at(s, p.to)))
            .collect()
    };
    assert_eq!(paths(d, &s), paths(&c.diff, &cs));
    // growth and shrinkage are listed without what moved
    for (dir, all) in [
        (Direction::Grow, c.diff.grow[0]),
        (Direction::Shrink, c.diff.shrink[0]),
    ] {
        let units = c.diff.changes(dir, usize::MAX, 0, None, DOMINANT, MINOR);
        assert_eq!(units.iter().map(|u| u.amount).sum::<i64>(), all);
    }
}

/// `from -> to` of every move, what kind and by what, largest first.
fn moves(d: &DiffTree) -> Vec<String> {
    let s = d.store.read();
    let mut list: Vec<&Move> = d.moves.iter().collect();
    list.sort_by_key(|m| (std::cmp::Reverse(m.target_alloc), at(&s, m.from)));
    list.iter()
        .map(|m| {
            let kind = match m.kind {
                MoveKind::File => "file",
                MoveKind::Folder => "folder",
                MoveKind::Files => "files",
            };
            let by = match m.by {
                Evidence::Id => "id",
                Evidence::Content => "content",
            };
            format!(
                "{kind} {} -> {} {}/{} by {by}",
                at(&s, m.from),
                at(&s, m.to),
                m.files,
                m.of
            )
        })
        .collect()
}

/// Compares two states of the disk as scans with these ids see them.
fn diff(before: &Disk, after: &Disk, ids: Ids) -> DiffTree {
    let d = compare(&before.scan(ids), &after.scan(ids), MoveScope::SameVolume);
    check(&d);
    d
}

/// A file or folder in the comparison and what it says of it.
fn row(d: &DiffTree, path: &str, status: Status) -> usize {
    let s = d.store.read();
    (1..s.len())
        .find(|&u| d.status[u] == status && at(&s, u as NodeId) == path)
        .unwrap_or_else(|| panic!("no {path} ({status:?})"))
}

const MB: i64 = 1 << 20;

/// Something that stays where it is, so that the ids can be judged.
fn quiet(d: &mut Disk) {
    d.folder("still", 40, 5000);
}

// --------------------------------------------------------------------------- one move

#[test]
fn a_folder_that_moved_is_one_move() {
    for ids in ALL_IDS {
        let mut a = Disk::new();
        quiet(&mut a);
        a.folder("work/project", 30, 10_000)
            .folder("work/project/src/deep", 20, 6000);
        a.add("archive", true, 0);
        let mut b = a.clone();
        b.mv("work/project", "archive/project-2025");
        let d = diff(&a, &b, ids);
        let by = if ids == Ids::Nothing { "content" } else { "id" };
        assert_eq!(
            moves(&d),
            [format!(
                "folder work/project -> archive/project-2025 50/50 by {by}"
            )],
            "{ids:?}"
        );
        assert_eq!((d.grow[0], d.shrink[0]), (0, 0));
        let m = &d.moves[0];
        assert_eq!((m.changed, m.grown, m.base_alloc), (0, 0, m.target_alloc));
    }
}

#[test]
fn a_renamed_file() {
    for ids in ALL_IDS {
        let mut a = Disk::new();
        quiet(&mut a);
        a.file("films/a.mkv.part", 700 * MB).file("films/b.mkv", MB);
        let mut b = a.clone();
        b.mv("films/a.mkv.part", "films/a.mkv");
        let d = diff(&a, &b, ids);
        if ids == Ids::Nothing {
            // the size and the time alone are not enough
            assert!(d.moves.is_empty());
            assert_eq!((d.grow[0], d.shrink[0]), (700 * MB, 700 * MB));
        } else {
            assert_eq!(
                moves(&d),
                ["file films/a.mkv.part -> films/a.mkv 1/1 by id"],
                "{ids:?}"
            );
            assert_eq!((d.grow[0], d.shrink[0]), (0, 0));
        }
    }
}

#[test]
fn a_file_in_another_folder() {
    for ids in ALL_IDS {
        let mut a = Disk::new();
        quiet(&mut a);
        a.file("down/film.mkv", 700 * MB)
            .file("down/note.txt", 900)
            .file("films/b.mkv", MB);
        let mut b = a.clone();
        b.mv("down/film.mkv", "films/film.mkv")
            .mv("down/note.txt", "films/note.txt");
        let d = diff(&a, &b, ids);
        let got = moves(&d);
        if ids == Ids::Nothing {
            // a small file alone says nothing
            assert_eq!(got, ["file down/film.mkv -> films/film.mkv 1/1 by content"]);
            assert_eq!((d.grow[0], d.shrink[0]), (900, 900));
        } else {
            assert_eq!(
                got,
                [
                    "file down/film.mkv -> films/film.mkv 1/1 by id",
                    "file down/note.txt -> films/note.txt 1/1 by id"
                ],
                "{ids:?}"
            );
        }
    }
}

#[test]
fn many_files_between_two_folders_are_one_move() {
    let mut a = Disk::new();
    quiet(&mut a);
    a.folder("down", 60, 2 * MB).folder("films", 3, MB);
    for ids in ALL_IDS {
        let mut b = a.clone();
        for i in 0..30 {
            let name = format!("f{i:03}.bin");
            b.mv(&format!("down/{name}"), &format!("films/got-{name}"));
        }
        let d = diff(&a, &b, ids);
        match ids {
            Ids::Nothing => assert!(d.moves.is_empty()),
            _ => assert_eq!(moves(&d), ["files down -> films 30/30 by id"], "{ids:?}"),
        }
    }
}

#[test]
fn a_moved_folder_that_was_worked_in() {
    for ids in ALL_IDS {
        let mut a = Disk::new();
        quiet(&mut a);
        a.folder("p", 40, 10_000).folder("p/sub", 10, 8000);
        a.file("p/index.db", 100_000);
        let mut b = a.clone();
        b.mv("p", "q/p")
            .write("q/p/f001.bin", 30_001)
            .write("q/p/f002.bin", 5002)
            .save("q/p/index.db", 160_000)
            .delete("q/p/f003.bin")
            .file("q/p/new.bin", 777);
        let d = diff(&a, &b, ids);
        let by = if ids == Ids::Nothing { "content" } else { "id" };
        assert_eq!(
            moves(&d),
            [format!("folder p -> q/p 50/51 by {by}")],
            "{ids:?}"
        );
        let m = &d.moves[0];
        assert_eq!(m.changed, 3, "{ids:?}");
        assert_eq!(m.grown, 20_000 - 5000 + 60_000);
        // what was added since grew, what is gone shrank, the rest moved
        assert_eq!(d.grow[0], 20_000 + 60_000 + 777);
        assert_eq!(d.shrink[0], 5000 + 10_003);
    }
}

#[test]
fn a_new_folder_of_the_same_name_where_it_was() {
    for ids in ALL_IDS {
        let mut a = Disk::new();
        quiet(&mut a);
        a.folder("logs", 20, 50_000);
        let mut b = a.clone();
        b.mv("logs", "old/logs").folder("logs", 5, 9);
        let d = diff(&a, &b, ids);
        if ids == Ids::Nothing {
            // f000 … f004 are at their path; of the others half are elsewhere: no folder is gone
            // as a whole, and small files alone say nothing
            assert!(d.moves.is_empty());
            continue;
        }
        let want = match ids {
            // the folders have no ids and `logs` is there: its files moved
            Ids::FilesOnly => "files logs -> old/logs 20/20 by id",
            _ => "folder logs -> old/logs 20/20 by id",
        };
        assert_eq!(moves(&d), [want], "{ids:?}");
        // the new ones are new, not smaller ones of the same name
        assert_eq!((d.grow[0], d.shrink[0]), (5 * 9 + 10, 0));
        row(&d, "logs/f000.bin", Status::Added);
        row(&d, "logs/f000.bin", Status::Removed);
    }
}

#[test]
fn a_new_file_of_the_same_name_where_it_was() {
    for ids in [Ids::Full, Ids::Record, Ids::Inode, Ids::FilesOnly] {
        let mut a = Disk::new();
        quiet(&mut a);
        a.file("down/disk.iso", 5000 * MB).file("isos/x.iso", 7);
        let mut b = a.clone();
        b.mv("down/disk.iso", "isos/disk.iso")
            .file("down/disk.iso", 3 * MB);
        let d = diff(&a, &b, ids);
        assert_eq!(moves(&d), ["file down/disk.iso -> isos/disk.iso 1/1 by id"]);
        assert_eq!((d.grow[0], d.shrink[0]), (3 * MB, 0));
    }
}

#[test]
fn two_folders_that_swapped_their_names() {
    for ids in [Ids::Full, Ids::Record, Ids::Inode] {
        let mut a = Disk::new();
        quiet(&mut a);
        a.folder("v1", 20, 10_000).folder("v2", 20, 90_000);
        let mut b = a.clone();
        b.swap("v1", "v2");
        let d = diff(&a, &b, ids);
        assert_eq!(
            moves(&d),
            ["folder v2 -> v1 20/20 by id", "folder v1 -> v2 20/20 by id"],
            "{ids:?}"
        );
        assert_eq!((d.grow[0], d.shrink[0]), (0, 0));
    }
}

#[test]
fn two_files_that_swapped_their_names() {
    for ids in [Ids::Full, Ids::Record, Ids::FilesOnly] {
        let mut a = Disk::new();
        quiet(&mut a);
        a.file("a.vhd", 10 * MB).file("b.vhd", 30 * MB);
        a.folder("f", 10, 5000);
        let mut b = a.clone();
        b.swap("a.vhd", "b.vhd");
        let d = diff(&a, &b, ids);
        assert_eq!(
            moves(&d),
            [
                "file b.vhd -> a.vhd 1/1 by id",
                "file a.vhd -> b.vhd 1/1 by id"
            ]
        );
        // in a folder that moved, too
        b.mv("f", "g").swap("g/f001.bin", "g/f002.bin");
        let d = diff(&a, &b, ids);
        let s = d.store.read();
        let went = |from: &str| {
            let r = row(&d, from, Status::Removed) as NodeId;
            at(&s, d.moved_with(r).unwrap().0)
        };
        assert_eq!(went("f/f001.bin"), "g/f002.bin", "{ids:?}");
        assert_eq!(went("f/f002.bin"), "g/f001.bin");
        assert_eq!(went("f/f003.bin"), "g/f003.bin");
        assert_eq!((d.grow[0], d.shrink[0]), (0, 0));
    }
}

#[test]
fn into_its_own_folder_and_out_again() {
    for ids in [Ids::Full, Ids::Record, Ids::Inode] {
        let mut a = Disk::new();
        quiet(&mut a);
        a.folder("data", 20, 10_000).folder("data/in", 8, 7000);
        let mut b = a.clone();
        b.mv("data", "tmp").mv("tmp", "data/old");
        let down = diff(&a, &b, ids);
        assert_eq!(
            moves(&down),
            ["folder data -> data/old 28/28 by id"],
            "{ids:?}"
        );
        assert_eq!((down.grow[0], down.shrink[0]), (0, 0));
        let up = diff(&b, &a, ids);
        assert_eq!(
            moves(&up),
            ["folder data/old -> data 28/28 by id"],
            "{ids:?}"
        );
        assert_eq!((up.grow[0], up.shrink[0]), (0, 0));
    }
}

#[test]
fn a_folder_that_left_a_moved_folder() {
    for ids in [Ids::Full, Ids::Record, Ids::Inode] {
        let mut a = Disk::new();
        quiet(&mut a);
        a.folder("p", 20, 10_000).folder("p/sub", 6, 40_000);
        let mut b = a.clone();
        b.mv("p/sub", "elsewhere/sub").mv("p", "q");
        b.folder("q/sub", 6, 11); // and another one took its place
        let d = diff(&a, &b, ids);
        assert_eq!(
            moves(&d),
            [
                "folder p/sub -> elsewhere/sub 6/6 by id",
                "folder p -> q 20/26 by id"
            ],
            "{ids:?}"
        );
        assert_eq!((d.grow[0], d.shrink[0]), (6 * 11 + 15, 0));
    }
}

#[test]
fn folders_merged_into_one() {
    for ids in ALL_IDS {
        let mut a = Disk::new();
        quiet(&mut a);
        a.folder("x/photos", 12, 2 * MB).folder("photos", 2, 5);
        for i in 0..12 {
            a.file(&format!("y/photos/g{i}.jpg"), 3 * MB + i);
        }
        let mut b = a.clone();
        for i in 0..12 {
            b.mv(
                &format!("x/photos/f{i:03}.bin"),
                &format!("photos/x{i}.jpg"),
            );
            b.mv(&format!("y/photos/g{i}.jpg"), &format!("photos/g{i}.jpg"));
        }
        b.delete("x").delete("y");
        let d = diff(&a, &b, ids);
        let got = moves(&d);
        match ids {
            // renamed on the way: only the ids know
            Ids::Nothing => assert_eq!(got, ["folder y/photos -> photos 12/12 by content"]),
            _ => assert_eq!(
                got,
                [
                    "folder y/photos -> photos 12/12 by id",
                    "files x/photos -> photos 12/12 by id"
                ],
                "{ids:?}"
            ),
        }
    }
}

// --------------------------------------------------------------------------- copies

#[test]
fn copied_and_the_original_deleted() {
    for ids in ALL_IDS {
        let mut a = Disk::new();
        quiet(&mut a);
        a.folder("job", 30, 10_000).folder("job/raw", 10, 20_000);
        a.file("big.zip", 40 * MB);
        a.add("keep", true, 0);
        let mut b = a.clone();
        b.copy("job", "keep/job").copy("big.zip", "keep/big.zip");
        b.delete("job").delete("big.zip");
        let d = diff(&a, &b, ids);
        assert_eq!(
            moves(&d),
            [
                "file big.zip -> keep/big.zip 1/1 by content",
                "folder job -> keep/job 40/40 by content"
            ],
            "{ids:?}"
        );
        assert_eq!((d.grow[0], d.shrink[0]), (0, 0));
    }
}

#[test]
fn a_copy_that_was_worked_in_after_the_original_was_deleted() {
    for ids in ALL_IDS {
        let mut a = Disk::new();
        quiet(&mut a);
        a.folder("job", 30, 10_000);
        let mut b = a.clone();
        b.copy("job", "keep/job").delete("job");
        b.write("keep/job/f004.bin", 12_004)
            .save("keep/job/f005.bin", 9005);
        let d = diff(&a, &b, ids);
        assert_eq!(
            moves(&d),
            ["folder job -> keep/job 30/30 by content"],
            "{ids:?}"
        );
        assert_eq!((d.moves[0].known, d.moves[0].changed), (28, 2));
        assert_eq!((d.grow[0], d.shrink[0]), (2000, 1000), "{ids:?}");
    }
}

#[test]
fn a_copy_that_was_there_all_the_time_is_no_move() {
    for ids in ALL_IDS {
        let mut a = Disk::new();
        quiet(&mut a);
        a.folder("one", 20, 2 * MB).copy("one", "two");
        let mut b = a.clone();
        b.delete("one");
        let d = diff(&a, &b, ids);
        assert!(d.moves.is_empty(), "{ids:?}");
        assert_eq!(d.shrink[0], d.base_alloc[row(&d, "one", Status::Removed)]);
    }
}

#[test]
fn of_two_new_copies_one_is_the_moved_one() {
    for ids in ALL_IDS {
        let mut a = Disk::new();
        quiet(&mut a);
        a.folder("one", 20, 2 * MB);
        let mut b = a.clone();
        b.copy("one", "x/one").copy("one", "y/one").delete("one");
        let d = diff(&a, &b, ids);
        assert_eq!(
            moves(&d),
            ["folder one -> x/one 20/20 by content"],
            "{ids:?}"
        );
        // the other one is new
        assert_eq!(d.grow[0], d.moves[0].target_alloc);
        // and two that became one: one of them is gone
        let back = diff(&b, &a, ids);
        assert_eq!(back.moves.len(), 1);
        assert_eq!(back.shrink[0], back.moves[0].target_alloc);
    }
}

#[test]
fn a_copy_of_a_file_that_was_then_changed_is_a_copy() {
    // the backup is new; the file itself was written anew and is where it was
    for ids in [Ids::Full, Ids::Record, Ids::FilesOnly, Ids::Inode] {
        let mut a = Disk::new();
        quiet(&mut a);
        a.file("mail.pst", 90 * MB);
        let mut b = a.clone();
        b.copy("mail.pst", "bak/mail.pst").save("mail.pst", 95 * MB);
        let d = diff(&a, &b, ids);
        assert!(d.moves.is_empty(), "{ids:?}: {:?}", moves(&d));
        assert_eq!((d.grow[0], d.shrink[0]), (95 * MB, 0));
    }
}

// --------------------------------------------------------------------------- what is no move

#[test]
fn small_files_of_common_names_say_nothing() {
    // a project deleted, another one made: the same files, with the times of the package
    for ids in ALL_IDS {
        let mut a = Disk::new();
        quiet(&mut a);
        for pkg in 0..40 {
            for (name, size) in [
                ("package.json", 9000),
                ("LICENSE", 11_000),
                ("index.js", 700),
                ("README.md", 6000),
            ] {
                a.file(&format!("old/node_modules/p{pkg}/{name}"), size);
            }
        }
        let mut b = a.clone();
        b.copy("old/node_modules", "new/node_modules").delete("old");
        let d = diff(&a, &b, ids);
        assert!(d.moves.is_empty(), "{ids:?}: {:?}", moves(&d));
        assert_eq!(d.grow[0], d.shrink[0]);
    }
}

#[test]
fn times_that_every_copy_has_say_nothing() {
    // npm stamps 1985 on every file it unpacks: a package installed elsewhere is not the old one
    for ids in ALL_IDS {
        let mut a = Disk::new();
        quiet(&mut a);
        a.folder("old/pkg", 30, 50_000);
        let stamp = |d: &mut Disk, below: &str| {
            for (p, i) in d.items.iter_mut() {
                if p.starts_with(below) {
                    i.written = 499_162_500;
                }
            }
        };
        stamp(&mut a, "old/");
        let mut b = a.clone();
        b.copy("old/pkg", "new/pkg").delete("old");
        assert!(diff(&a, &b, ids).moves.is_empty(), "{ids:?}");
    }
}

#[test]
fn a_folder_of_which_little_is_left_is_gone() {
    for ids in [Ids::Inode, Ids::Nothing, Ids::FilesOnly] {
        let mut a = Disk::new();
        quiet(&mut a);
        a.folder("lib", 40, 20_000);
        a.add("other", true, 0);
        let mut b = a.clone();
        b.mv("lib", "other/lib");
        for i in 0..30 {
            b.delete(&format!("other/lib/f{i:03}.bin"));
        }
        let d = diff(&a, &b, ids);
        match ids {
            Ids::Nothing => assert!(d.moves.is_empty()),
            // the ten that are left are still the same files
            _ => assert_eq!(moves(&d), ["files lib -> other/lib 10/10 by id"], "{ids:?}"),
        }
        assert_eq!(d.shrink[0], d.base_alloc[0] - d.target_alloc[0] + d.grow[0]);
    }
}

#[test]
fn numbers_given_out_again() {
    // everything below `gone` is deleted, and the new files get its numbers
    for ids in ALL_IDS {
        let mut a = Disk::new();
        quiet(&mut a);
        a.folder("gone", 60, 40_000).folder("gone/deep", 30, 70_000);
        let mut b = a.clone();
        b.delete("gone");
        b.folder("fresh", 60, 41_000)
            .folder("fresh/other", 30, 90_000);
        let reused = b.items.iter().filter(|(p, i)| {
            p.starts_with("fresh") && a.items.values().any(|x| x.record == i.record)
        });
        assert!(reused.count() > 60, "the test needs numbers used twice");
        let d = diff(&a, &b, ids);
        assert!(d.moves.is_empty(), "{ids:?}: {:?}", moves(&d));
    }
}

#[test]
fn numbers_given_out_again_to_files_as_large_and_as_old() {
    // unpacked twice: the same sizes and times, the numbers in another order. What has another
    // name than the file that had its number is another file.
    let mut a = Disk::new();
    quiet(&mut a);
    for i in 0..50 {
        a.file(&format!("parts/c{i:02}"), 4 * MB);
    }
    for (p, i) in a.items.iter_mut() {
        if p.starts_with("parts/") {
            i.written = 1_650_000_000;
        }
    }
    let mut b = a.clone();
    b.delete("parts");
    for i in 0..50 {
        b.file(&format!("again/d{:02}", (i * 7) % 50), 4 * MB);
    }
    for (p, i) in b.items.iter_mut() {
        if p.starts_with("again/") {
            i.written = 1_650_000_000;
        }
    }
    for ids in ALL_IDS {
        let d = diff(&a, &b, ids);
        assert!(d.moves.is_empty(), "{ids:?}: {:?}", moves(&d));
    }
}

#[test]
fn ids_that_mean_nothing() {
    // another drive under the letter, or a file system that numbers anew at every mount: the
    // files that did not change have other numbers, so nobody asks the numbers
    let mut a = Disk::new();
    quiet(&mut a);
    a.folder("p", 20, 10_000).folder("x", 20, 60_000);
    let mut b = a.clone();
    b.mv("p", "q");
    // the numbers of the files turned round
    let records: Vec<(u64, u16)> = b.items.values().map(|i| (i.record, i.count)).collect();
    for (i, r) in b.items.values_mut().zip(records.into_iter().rev()) {
        (i.record, i.count) = r;
    }
    for ids in [Ids::Full, Ids::Record, Ids::Inode, Ids::FilesOnly] {
        let d = diff(&a, &b, ids);
        assert_eq!(moves(&d), ["folder p -> q 20/20 by content"], "{ids:?}");
    }
}

#[test]
fn an_old_snapshot_and_a_new_scan() {
    // one side has no ids: names, sizes and times it is
    let mut a = Disk::new();
    quiet(&mut a);
    a.folder("p/deep/er", 20, 10_000).folder("p", 5, 8000);
    let mut b = a.clone();
    b.mv("p", "q");
    for ids in ALL_IDS {
        let d = compare(&a.scan(Ids::Nothing), &b.scan(ids), MoveScope::SameVolume);
        check(&d);
        assert_eq!(moves(&d), ["folder p -> q 25/25 by content"], "{ids:?}");
    }
}

#[test]
#[cfg(windows)]
fn an_mft_scan_and_a_scan_folder_by_folder() {
    // one has the reuse counts, the other doesn't
    let mut a = Disk::new();
    quiet(&mut a);
    a.folder("p", 20, 10_000).folder("gone", 20, 10_000);
    let mut b = a.clone();
    b.mv("p", "q").delete("gone").folder("new", 20, 30_000);
    for (x, y) in [(Ids::Record, Ids::Full), (Ids::Full, Ids::Record)] {
        let d = compare(&a.scan(x), &b.scan(y), MoveScope::SameVolume);
        check(&d);
        assert_eq!(moves(&d), ["folder p -> q 20/20 by id"]);
    }
}

#[test]
fn hard_links() {
    let mut a = Disk::new();
    quiet(&mut a);
    a.folder("store", 20, 50_000);
    for i in 0..20 {
        a.link(&format!("store/f{i:03}.bin"), &format!("venv/l{i:03}.bin"));
    }
    for ids in [Ids::Full, Ids::Record, Ids::Inode] {
        // the store moves behind the links: they count now
        let mut b = a.clone();
        b.mv("store", "zz/store");
        let d = diff(&a, &b, ids);
        assert_eq!(
            moves(&d),
            ["folder store -> zz/store 20/20 by id"],
            "{ids:?}"
        );
        // the files are as large as they were, although their bytes count elsewhere
        assert_eq!((d.moves[0].changed, d.moves[0].grown), (0, 0));
        assert_eq!(d.delta[0], 0);
        // one of the names goes: the file is not elsewhere, it still has the other name
        let mut b = a.clone();
        b.delete("store/f000.bin");
        assert!(diff(&a, &b, ids).moves.is_empty(), "{ids:?}");
        // both names renamed
        let mut b = a.clone();
        b.mv("store/f000.bin", "store/n.bin")
            .mv("venv/l000.bin", "venv/n.bin");
        let d = diff(&a, &b, ids);
        let linux = ids == Ids::Inode; // renamed and no creation time: which is which?
        assert_eq!(d.pairs.len(), if linux { 0 } else { 2 }, "{ids:?}");
        assert_eq!(d.delta[0], 0);
    }
}

#[test]
fn folders_with_blocks_of_their_own() {
    let mut a = Disk::new();
    quiet(&mut a);
    a.folder("p/x", 10, 9000).folder("p/y", 10, 9000);
    let mut b = a.clone();
    b.mv("p", "q");
    let d = compare(
        &a.scan_at(Ids::Inode, "/r", 4096),
        &b.scan_at(Ids::Inode, "/r", 4096),
        MoveScope::SameVolume,
    );
    check(&d);
    assert_eq!((d.grow[0], d.shrink[0]), (0, 0));
    let q = row(&d, "q", Status::Added);
    assert_eq!(d.moves[0].target_alloc, d.target_alloc[q] + 4096);
}

#[test]
fn the_scan_roots_are_volumes_of_their_own() {
    // a folder moved from one scanned drive to another one is not looked for yet; the numbers of
    // the two drives mean different files
    let mut a = Disk::new();
    a.folder("p", 20, 2 * MB).folder("still", 20, 5000);
    let mut without = a.clone();
    without.delete("p");
    let two = |x: &Disk, y: &Disk| {
        let store = Store::new();
        {
            let mut app = store.appender();
            let roots: Vec<NodeId> = ["/one", "/two"]
                .iter()
                .map(|p| {
                    app.add_root(p.as_bytes(), Kind::Dir, Flags::PENDING, Times::default())
                        .unwrap()
                })
                .collect();
            for (root, disk) in roots.into_iter().zip([x, y]) {
                let from = disk.scan(Ids::Record);
                let from = from.read();
                let mut todo = vec![(from.roots().next().unwrap(), root)];
                while let Some((old, new)) = todo.pop() {
                    let mut batch = EntryBatch::new();
                    for c in from.children(old) {
                        batch.push(Entry {
                            name: from.name_bytes(c),
                            kind: from.kind(c),
                            flags: Flags::NONE,
                            size: from.size(c),
                            alloc: from.alloc(c),
                            mtime: from.mtime(c),
                            ctime: from.ctime(c),
                            atime: 0,
                            ino: from.ino(c),
                            nlink: 1,
                            ext: 0,
                        });
                    }
                    let first = app.ingest_listing(new, &batch).unwrap();
                    for (k, c) in from.children(old).enumerate() {
                        if from.is_dir(c) {
                            todo.push((c, first + k as NodeId));
                        }
                    }
                }
            }
        }
        store
    };
    let (before, after) = (two(&a, &without), two(&without, &a));
    let d = compare(&before, &after, MoveScope::SameVolume);
    assert!(d.moves.is_empty(), "{:?}", moves(&d));
    // said to be on one volume (two folders of one drive), it is a move
    let (b, t) = (before.read(), after.read());
    let d = compare_with(
        &b,
        &t,
        CompareOptions {
            fold_case: Some(false),
            volumes: Some([vec![7, 7], vec![7, 7]]),
            ..CompareOptions::default()
        },
    )
    .unwrap();
    assert_eq!(moves(&d), ["folder one/p -> two/p 20/20 by id"]);
}

#[test]
fn off_is_off() {
    let mut a = Disk::new();
    quiet(&mut a);
    a.folder("p", 20, 10_000);
    let mut b = a.clone();
    b.mv("p", "q");
    let d = compare(&a.scan(Ids::Full), &b.scan(Ids::Full), MoveScope::Off);
    assert!(d.moves.is_empty() && d.pairs.is_empty() && d.moved.is_empty());
    assert_eq!(d.grow[0], d.shrink[0]);
    assert!(d.grow[0] > 0);
}

// --------------------------------------------------------------------------- random disks

/// Random changes to a random disk. The comparison may miss a move; it must never name a wrong
/// one, and with reuse counts or creation times it must find every one that they prove.
#[test]
fn random_changes() {
    let rounds = std::env::var("SK_ROUNDS")
        .ok()
        .and_then(|r| r.parse().ok())
        .unwrap_or(200);
    let mut found = 0;
    for seed in 0..rounds {
        let mut r = Rng::new(seed);
        let mut a = Disk::new();
        quiet(&mut a);
        for i in 0..r.range(3, 60) {
            let depth = r.range(1, 5);
            let mut path = String::new();
            for _ in 0..depth {
                path += &format!("d{}/", r.below(4));
            }
            let size = if r.chance(0.2) {
                r.range(MB, 5 * MB)
            } else {
                r.range(0, 30_000)
            };
            let name = format!(
                "{path}n{}",
                if r.chance(0.7) { i } else { r.below(6) as i64 }
            );
            if !a.items.contains_key(&name) {
                a.file(&name, size);
            }
        }
        let mut b = a.clone();
        for step in 0..r.range(1, 14) {
            let all: Vec<String> = b
                .items
                .keys()
                .filter(|k| !k.starts_with("still"))
                .cloned()
                .collect();
            if all.is_empty() {
                break;
            }
            let p = r.pick(&all).clone();
            let dirs: Vec<&String> = all.iter().filter(|k| b.items[*k].dir).collect();
            let into = if dirs.is_empty() || r.chance(0.3) {
                format!("new{}", r.below(3))
            } else {
                (*r.pick(&dirs)).clone()
            };
            let name = p.rsplit('/').next().unwrap().to_owned();
            let name = if r.chance(0.3) {
                format!("r{step}")
            } else {
                name
            };
            let to = format!("{into}/{name}");
            let inside = to.starts_with(&format!("{p}/")) || to == p;
            match r.below(10) {
                0..=4 => {
                    if !inside && !b.items.contains_key(&to) {
                        let was_file = b.items.get(&into).is_some_and(|i| !i.dir);
                        if !was_file {
                            b.mv(&p, &to);
                        }
                    }
                }
                5 => {
                    b.delete(&p);
                }
                6 | 7 => {
                    if !b.items[&p].dir {
                        let size = r.range(0, 40_000);
                        if r.chance(0.5) {
                            b.write(&p, size);
                        } else {
                            b.save(&p, size);
                        }
                    }
                }
                8 => {
                    let at = format!("{into}/x{step}");
                    let was_file = b.items.get(&into).is_some_and(|i| !i.dir);
                    if !was_file && !b.items.contains_key(&at) {
                        let size = r.range(0, 60_000);
                        b.file(&at, size);
                    }
                }
                _ => {
                    let q = r.pick(&all).clone();
                    let nested = q.starts_with(&format!("{p}/")) || p.starts_with(&format!("{q}/"));
                    if q != p && !nested {
                        b.swap(&p, &q);
                    }
                }
            }
        }
        let now: HashMap<u64, (&String, &Item)> =
            b.items.iter().map(|(p, i)| (i.uid, (p, i))).collect();
        for ids in ALL_IDS {
            let d = diff(&a, &b, ids);
            let s = d.store.read();
            let mut went: HashMap<String, String> = HashMap::new();
            for p in &d.pairs {
                went.insert(at(&s, p.from), at(&s, p.to));
            }
            found += went.len();
            // what is said to be elsewhere is there
            for (from, to) in &went {
                let (x, y) = (&a.items[from], &b.items[to]);
                if x.uid == y.uid {
                    continue;
                }
                // folders without a number are what is in them
                if x.dir && matches!(ids, Ids::FilesOnly | Ids::Nothing) {
                    continue;
                }
                // written anew under its name in a folder that moved (the folder tells), or a
                // folder made anew with the name and the files of the one that is gone
                let told = d.moves.iter().any(|m| {
                    let rest = from.strip_prefix(&at(&s, m.from));
                    m.kind == MoveKind::Folder
                        && rest.is_some_and(|r| r.is_empty() || r.starts_with('/'))
                        && rest == to.strip_prefix(&at(&s, m.to))
                        && (x.dir || rest != Some(""))
                });
                assert!(
                    told,
                    "seed {seed} {ids:?}: {from} is not {to}: {:?}",
                    moves(&d)
                );
            }
            // what the ids prove is found
            if !matches!(ids, Ids::Full | Ids::Record) {
                continue;
            }
            for (from, x) in a.items.iter().filter(|(_, x)| !x.dir) {
                let Some((to, y)) = now.get(&x.uid) else {
                    continue;
                };
                let name = |p: &str| p.rsplit('/').next().unwrap().to_owned();
                let sure = (ids == Ids::Full && cfg!(windows))
                    || name(from) == name(to)
                    || (x.size, x.written) == (y.size, y.written);
                if from != *to && sure {
                    assert_eq!(
                        went.get(from),
                        Some(*to),
                        "seed {seed} {ids:?}: {from} went to {to}: {:?}",
                        moves(&d)
                    );
                }
            }
        }
    }
    assert!(found > 1000, "{found}");
}
