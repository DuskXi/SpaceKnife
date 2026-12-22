//! Which name of a hard-linked file counts (`sk_store::links`).

use std::collections::BTreeMap;

use sk_store::links::{LinkRules, settle, settle_marked, settle_on};
use sk_store::mutate;
use sk_store::testing::{Rng, check_invariants, find};
use sk_store::*;

const DUP: Flags = Flags::HARDLINK_DUP;

fn file(name: &str, ino: u64, dup: bool) -> Entry<'_> {
    Entry {
        flags: if dup { DUP } else { Flags::NONE },
        ino,
        nlink: 2,
        ..Entry::file(name.as_bytes(), 100, 4096)
    }
}

fn batch(entries: &[Entry<'_>]) -> EntryBatch {
    let mut b = EntryBatch::new();
    for e in entries {
        b.push(*e);
    }
    b
}

/// `/r` with the folders `b` and `a` (listed in this order), one file listing each.
fn two_folders(b: &[Entry<'_>], a: &[Entry<'_>]) -> Store {
    let store = Store::new();
    {
        let mut app = store.appender();
        let root = app.add_root_dir("/r").unwrap();
        let dirs = app
            .ingest_listing(root, &batch(&[Entry::dir(b"b"), Entry::dir(b"a")]))
            .unwrap();
        app.ingest_listing(dirs, &batch(b)).unwrap();
        app.ingest_listing(dirs + 1, &batch(a)).unwrap();
    }
    store
}

fn counts(s: &Nodes, path: &str) -> bool {
    !s.flags(find(s, path)).intersects(DUP)
}

#[test]
fn the_first_path_counts_whichever_was_listed_first() {
    let store = two_folders(&[file("x", 7, false)], &[file("z", 7, true)]);
    let changed = settle(&mut store.write(), vec![7, 0, 7], &LinkRules::default());
    let s = store.read();
    let (x, z) = (find(&s, "b/x"), find(&s, "a/z"));
    assert_eq!(BTreeMap::from_iter(changed), [(x, -4096), (z, 4096)].into());
    assert!(counts(&s, "a/z") && !counts(&s, "b/x"));
    assert_eq!(s.tot_alloc(find(&s, "a")), 4096);
    assert_eq!(s.tot_alloc(find(&s, "b")), 0);
    assert_eq!((s.tot_alloc(0), s.tot_size(0)), (4096, 100));
    check_invariants(&s).unwrap();
}

#[test]
fn settling_again_changes_nothing() {
    let store = two_folders(&[file("x", 7, true)], &[file("z", 7, false)]);
    let version = store.version();
    assert!(settle_marked(&mut store.write(), &LinkRules::default()).is_empty());
    assert_eq!(store.version(), version);
}

#[test]
fn a_name_that_is_the_only_one_left_counts() {
    let store = two_folders(&[file("x", 7, true)], &[file("other", 8, false)]);
    settle(&mut store.write(), vec![7], &LinkRules::default());
    let s = store.read();
    assert!(counts(&s, "b/x") && counts(&s, "a/other"));
    assert_eq!(s.tot_alloc(0), 8192);
    check_invariants(&s).unwrap();
}

#[test]
fn every_name_says_how_many_there_are() {
    let with = |name, nlink, dup| Entry {
        nlink,
        ..file(name, 7, dup)
    };
    // the first was listed before the others were made; one more name lies outside the tree
    let old = with("z", 1, false);
    let store = two_folders(&[with("x", 4, true), with("y", 4, true)], &[old]);
    let numbers = |store: &Store| {
        let s = store.read();
        ["b/x", "b/y", "a/z"].map(|p| s.nlink(find(&s, p)))
    };
    let version = store.version();
    assert!(settle(&mut store.write(), vec![7], &LinkRules::default()).is_empty());
    assert_eq!(numbers(&store), [4; 3]);
    assert!(store.version() > version);
    // where listings do not say: the names in the tree
    let rules = LinkRules {
        count_names: true,
        ..LinkRules::default()
    };
    assert!(settle(&mut store.write(), vec![7], &rules).is_empty());
    assert_eq!(numbers(&store), [3; 3]);
}

#[test]
fn the_same_id_on_two_devices_is_two_files() {
    let store = Store::new();
    let roots = {
        let mut app = store.appender();
        let c = app.add_root_dir("/c").unwrap();
        let d = app.add_root_dir("/d").unwrap();
        app.ingest_listing(c, &batch(&[file("x", 7, false), file("y", 7, true)]))
            .unwrap();
        app.ingest_listing(d, &batch(&[file("x", 7, false)]))
            .unwrap();
        [(c, 1), (d, 2)]
    };
    let rules = LinkRules {
        devices: &roots,
        ..LinkRules::default()
    };
    assert!(settle(&mut store.write(), vec![7], &rules).is_empty());
    assert_eq!(store.read().tot_alloc(0), 8192);
    // two roots on one device: one file
    let one = [(roots[0].0, 1), (roots[1].0, 1)];
    let rules = LinkRules {
        devices: &one,
        ..LinkRules::default()
    };
    settle(&mut store.write(), vec![7], &rules);
    let s = store.read();
    assert_eq!(s.tot_alloc(0), 4096);
    assert_eq!(s.tot_alloc(roots[0].0), 4096);
    check_invariants(&s).unwrap();
}

#[test]
fn below_mount_points_names_that_count_stay() {
    // one root scanned across mount points: only the scan knew these are two files
    let store = two_folders(
        &[file("x", 7, false), file("y", 7, true)],
        &[file("z", 7, false)],
    );
    let rules = LinkRules {
        mixed: true,
        ..LinkRules::default()
    };
    assert!(settle(&mut store.write(), vec![7], &rules).is_empty());
    assert_eq!(store.read().tot_alloc(0), 8192);
}

#[test]
fn a_pseudo_folder_comes_after_the_real_ones() {
    let store = Store::new();
    {
        let mut app = store.appender();
        let root = app.add_root_dir("/r").unwrap();
        let pseudo = Entry {
            flags: Flags::VIRTUAL,
            ..Entry::dir(b"$orphans")
        };
        let dirs = app
            .ingest_listing(root, &batch(&[pseudo, Entry::dir(b"a")]))
            .unwrap();
        app.ingest_listing(dirs, &batch(&[file("x", 7, false)]))
            .unwrap();
        app.ingest_listing(dirs + 1, &batch(&[file("x", 7, true)]))
            .unwrap();
    }
    settle_marked(&mut store.write(), &LinkRules::default());
    assert!(counts(&store.read(), "a/x"));
}

#[cfg(windows)]
#[test]
fn record_numbers_with_different_reuse_counts_are_different_files() {
    let id = |seq: u64| 7 | seq << 48;
    // the old file's row is still there, the record already belongs to a new file
    let store = two_folders(&[file("new", id(4), false)], &[file("old", id(3), false)]);
    assert!(settle(&mut store.write(), vec![7], &LinkRules::default()).is_empty());
    // a row without the count (an MFT scan's) may be either: taken as the same file
    let store = two_folders(&[file("x", id(4), false)], &[file("y", 7, false)]);
    settle(&mut store.write(), vec![7], &LinkRules::default());
    assert_eq!(store.read().tot_alloc(0), 4096);
}

/// Relists say which files need settling: a new name, a name gone (alone or with its folder), a
/// name that is another file now.
#[test]
fn a_relist_names_the_files_to_settle() {
    let relist = |store: &Store, folder: &str, entries: &[Entry<'_>]| {
        let mut w = store.write();
        let node = if folder.is_empty() {
            w.roots().next().unwrap()
        } else {
            find(&w, folder)
        };
        let mut links = mutate::relist(&mut w, node, &batch(entries)).unwrap().links;
        links.sort_unstable();
        links.dedup();
        settle(&mut w, links.clone(), &LinkRules::default());
        check_invariants(&w).unwrap();
        links
    };
    let once = |name, ino| Entry {
        nlink: 1,
        ..file(name, ino, false)
    };
    let store = two_folders(
        &[file("x", 7, true), once("alone", 9)],
        &[file("z", 7, false)],
    );
    assert_eq!(store.read().tot_alloc(0), 8192);
    // nothing new: nothing to settle
    let same = [file("x", 7, false), once("alone", 9)];
    assert!(relist(&store, "b", &same).is_empty());
    assert!(!counts(&store.read(), "b/x"));
    // «alone» gets a second name here
    let more = [
        file("x", 7, false),
        file("alone", 9, false),
        file("again", 9, false),
    ];
    assert_eq!(relist(&store, "b", &more), [9]);
    assert!(counts(&store.read(), "b/again") && !counts(&store.read(), "b/alone"));
    assert_eq!(store.read().tot_alloc(0), 8192);
    // a listing that does not say how many names a file has: any new one may be a second
    let unknown = |name, ino| Entry {
        nlink: 0,
        ..file(name, ino, false)
    };
    assert_eq!(
        relist(&store, "a", &[unknown("z", 7), unknown("new", 11)]),
        [11]
    );
    {
        let s = store.read();
        assert_eq!(s.nlink(find(&s, "a/z")), 2); // kept
        assert_eq!(s.nlink(find(&s, "a/new")), 1);
    }
    // the counted name is saved as a new file: the other name counts from now on
    assert_eq!(
        relist(&store, "a", &[once("z", 12), unknown("new", 11)]),
        [7]
    );
    assert!(counts(&store.read(), "b/x") && counts(&store.read(), "a/z"));
    assert_eq!(store.read().tot_alloc(0), 4 * 4096);
    // a marked name becomes another file: it counts as itself
    let saved = [
        file("x", 7, false),
        once("alone", 20),
        file("again", 9, false),
    ];
    assert_eq!(relist(&store, "b", &saved), [9]);
    assert!(counts(&store.read(), "b/alone") && counts(&store.read(), "b/again"));
    // a folder goes with every name in it
    assert_eq!(relist(&store, "", &[Entry::dir(b"a")]), [7, 9]);
    assert_eq!(store.read().tot_alloc(0), 8192);
}

#[test]
fn random_trees_keep_one_name_of_every_file() {
    for seed in 0..20 {
        let mut rng = Rng::new(seed);
        let store = Store::new();
        {
            let mut app = store.appender();
            let mut folders = vec![app.add_root_dir("/r").unwrap()];
            let mut seen = std::collections::HashSet::new();
            for _ in 0..40 {
                let at = rng.below(folders.len() as u64) as usize;
                let folder = folders.swap_remove(at);
                let names: Vec<(String, bool, u64)> = (0..2 + rng.below(8))
                    .map(|i| {
                        let name = format!("{}{i}", (b'a' + rng.below(26) as u8) as char);
                        (name, i < 2 || rng.chance(0.2), 1 + rng.below(60))
                    })
                    .collect();
                let entries: Vec<Entry<'_>> = names
                    .iter()
                    .map(|(name, dir, ino)| {
                        if *dir {
                            Entry::dir(name.as_bytes())
                        } else {
                            // at times marked wrongly: none or several count
                            let dup = !seen.insert(*ino) ^ rng.chance(0.1);
                            file(name, *ino, dup)
                        }
                    })
                    .collect();
                let start = app.ingest_listing(folder, &batch(&entries)).unwrap();
                for (i, e) in names.iter().enumerate() {
                    if e.1 {
                        folders.push(start + i as NodeId);
                    }
                }
            }
        }
        let threads = 1 + seed as usize % 6;
        settle_on(
            &mut store.write(),
            (0..=61).collect(),
            &LinkRules::default(),
            threads,
        );
        let s = store.read();
        check_invariants(&s).unwrap();
        let mut names: BTreeMap<u64, Vec<(Vec<u8>, bool)>> = BTreeMap::new();
        for i in 1..s.len() as NodeId {
            if s.kind(i) == Kind::File {
                // folder by folder: the separator sorts before every byte of a name
                let path = s.path_lossy(i).replace(['/', '\\'], "\0").into_bytes();
                let counted = !s.flags(i).intersects(DUP);
                names.entry(s.ino(i)).or_default().push((path, counted));
            }
        }
        for (ino, mut group) in names {
            group.sort();
            let counted: Vec<bool> = group.iter().map(|g| g.1).collect();
            assert!(counted[0], "seed {seed}, file {ino}");
            assert!(!counted[1..].contains(&true), "seed {seed}, file {ino}");
        }
    }
}
