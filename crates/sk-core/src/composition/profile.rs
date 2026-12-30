//! What the largest folders below a folder are made of, from one walk over the scan.

use std::collections::{BinaryHeap, HashMap};

use sk_store::{Flags, Kind, NodeId, Nodes, StoreError};

use super::marks::{Beside, Finder, MARKS, Mark};
use super::material::{self, How, MATERIALS, Material, Named, Set};
use crate::known::find::Found;

/// What lies in a folder, counted.
#[derive(Clone, Debug)]
pub struct Tally {
    /// logical bytes
    pub sizes: [i64; MATERIALS],
    /// allocated bytes
    pub bytes: [i64; MATERIALS],
    pub files: [u32; MATERIALS],
    pub marks: [u32; MARKS],
    /// how many folders below this one each mark is found at the nearest (0: right in it)
    pub depth: [u8; MARKS],
    /// pictures and videos whose names were looked at, those a camera had named, and those named
    /// by the second
    pub looked: u32,
    pub camera: u32,
    pub timed: u32,
    pub folders: u32,
    /// further links to files that are counted elsewhere
    pub linked: u32,
    /// allocated and logical bytes of the largest file
    pub largest: (i64, i64),
}

impl Tally {
    fn new() -> Tally {
        Tally {
            sizes: [0; MATERIALS],
            bytes: [0; MATERIALS],
            files: [0; MATERIALS],
            marks: [0; MARKS],
            depth: [u8::MAX; MARKS],
            looked: 0,
            camera: 0,
            timed: 0,
            folders: 0,
            linked: 0,
            largest: (0, 0),
        }
    }

    fn file(&mut self, m: Material, size: i64, bytes: i64) {
        self.sizes[m as usize] += size;
        self.bytes[m as usize] += bytes;
        self.files[m as usize] += 1;
        self.largest = (self.largest.0.max(bytes), self.largest.1.max(size));
    }

    fn mark(&mut self, m: Mark, depth: u8) {
        self.marks[m as usize] += 1;
        let d = &mut self.depth[m as usize];
        *d = depth.min(*d);
    }

    fn add(&mut self, below: &Tally, far: u8) {
        for i in 0..MATERIALS {
            self.sizes[i] += below.sizes[i];
            self.bytes[i] += below.bytes[i];
            self.files[i] += below.files[i];
        }
        for i in 0..MARKS {
            self.marks[i] += below.marks[i];
            self.depth[i] = self.depth[i].min(below.depth[i].saturating_add(far));
        }
        self.looked += below.looked;
        self.camera += below.camera;
        self.timed += below.timed;
        self.folders += below.folders;
        self.linked += below.linked;
        self.largest.0 = self.largest.0.max(below.largest.0);
        self.largest.1 = self.largest.1.max(below.largest.1);
    }

    /// Whether hardly anything of it is on this disk (kept online, or so small that it lies in the
    /// file table): then its sizes say what it is made of, not the space it takes.
    pub fn logical(&self) -> bool {
        logical(self.sizes.iter().sum(), self.all_bytes())
    }
    /// What the shares go by.
    pub fn weight(&self) -> &[i64; MATERIALS] {
        if self.logical() {
            &self.sizes
        } else {
            &self.bytes
        }
    }
    pub fn total(&self) -> i64 {
        self.weight().iter().sum()
    }
    /// The part of it the largest file takes.
    pub fn largest_part(&self) -> f64 {
        let (bytes, size) = self.largest;
        let of = if self.logical() { size } else { bytes };
        of as f64 / self.total().max(1) as f64
    }
    pub fn all_bytes(&self) -> i64 {
        self.bytes.iter().sum()
    }
    pub fn all_files(&self) -> u32 {
        self.files.iter().sum()
    }
    /// Whether the data files are small ones: settings, lists and test data, as every project has
    /// them, not what somebody collected.
    pub fn small_data(&self) -> bool {
        let m = Material::Dataset as usize;
        self.sizes[m] < i64::from(self.files[m]) << 20
    }
    /// The part of the weight these take, 0 to 1.
    pub fn share(&self, of: Set) -> f64 {
        let total = self.total();
        if total <= 0 {
            return 0.0;
        }
        let weight = self.weight();
        let part: i64 = Material::ALL
            .iter()
            .filter(|&&m| of.has(m))
            .map(|&m| weight[m as usize])
            .sum();
        part as f64 / total as f64
    }
    pub fn count(&self, of: Set) -> u32 {
        Material::ALL
            .iter()
            .filter(|&&m| of.has(m))
            .map(|&m| self.files[m as usize])
            .sum()
    }
    pub fn marked(&self, m: Mark) -> u32 {
        self.marks[m as usize]
    }
    /// Whether the mark is found in the folder or no more than `depth` folders below it.
    pub fn has(&self, m: Mark, depth: u8) -> bool {
        self.depth[m as usize] <= depth
    }
}

/// A folder and what is in it.
#[derive(Clone, Debug)]
pub struct Profile {
    pub node: NodeId,
    /// the nearest folder above it that has a profile
    pub above: Option<u32>,
    /// how many folders it lies below `above` (1: right in it)
    pub far: u8,
    /// everything in it
    pub all: Tally,
    /// without what is in the folders below it that have a profile
    pub own: Tally,
}

/// The profiles of a folder and of the largest folders below it; whatever is above another comes
/// before it.
pub struct Profiles {
    pub list: Vec<Profile>,
    /// the files of [`LARGE`] and more
    pub large: Vec<Large>,
    /// by extension, how much of it isn't told
    untold: HashMap<u16, i64>,
    at: HashMap<NodeId, u32>,
}

/// A file worth a look by itself.
#[derive(Clone, Copy, Debug)]
pub struct Large {
    pub node: NodeId,
    /// the profile it is counted in
    pub owner: u32,
    pub material: Material,
}

/// A file this large (allocated) is one a rule may know by itself: the page file, a disk of a
/// virtual machine.
const LARGE: i64 = 256 << 20;

fn logical(size: i64, alloc: i64) -> bool {
    alloc < size / 20
}

/// What to look at besides the folder itself.
#[derive(Clone, Copy, Debug, Default)]
pub struct Below<'a> {
    /// these, however small
    pub also: &'a [NodeId],
    /// this many of the largest folders
    pub most: usize,
    /// and none smaller than this part of the whole (1/n; 0: any)
    pub least: i64,
}

/// Pictures of a folder whose names are looked at before only every sixteenth is.
const NAMES: u32 = 64;

struct Frame {
    a: NodeId,
    b: NodeId,
    owner: u32,
    /// how many folders below its owner
    depth: u8,
    /// levels left in which weights belong to the numbered folder `step`
    within: u8,
    step: u32,
    /// in a folder of version control
    history: bool,
    /// what the known place it is in says of files that nothing else is known of
    here: Option<Material>,
}

impl Profiles {
    pub fn get(&self, node: NodeId) -> Option<&Profile> {
        self.at.get(&node).map(|&i| &self.list[i as usize])
    }
    pub fn index(&self, node: NodeId) -> Option<usize> {
        self.at.get(&node).map(|&i| i as usize)
    }

    /// `found`: the known places of the scan.
    pub fn build(
        nodes: &Nodes,
        top: NodeId,
        below: Below<'_>,
        found: Option<&Found>,
    ) -> Result<Profiles, StoreError> {
        Profiles::walk(nodes, top, below, found, |_, _, _| ())
    }

    /// The same, telling of each file that counts: the profile it counts in, and what it is.
    pub fn walk(
        nodes: &Nodes,
        top: NodeId,
        below: Below<'_>,
        found: Option<&Found>,
        mut each: impl FnMut(NodeId, u32, Material),
    ) -> Result<Profiles, StoreError> {
        let stop = crate::aside::here();
        let mut chosen = choose(nodes, top, below);
        let table = nodes.ext_table();
        let how = material::by_extension(&table);
        let finder = Finder::new(&table);
        let whole = top == 0 || nodes.is_dir(top);
        let places = places(found);
        let here = std::iter::once(top)
            .chain(nodes.ancestors(top))
            .find_map(|n| places.get(&n).copied());
        if !whole {
            let own = &mut chosen.list[0].own;
            let (size, alloc) = nodes.effective_size(top);
            let m = how
                .get(nodes.ext(top) as usize)
                .map_or(Material::Unknown, |h| h.tell(size, nodes.name_bytes(top)));
            let m = told_by_place(m, here);
            own.file(m, size, alloc);
            each(top, 0, m);
        }
        // numbered folders: whose they are, and whether weights lie in them
        let mut steps: Vec<(u32, u8, bool)> = Vec::new();
        const NO_STEP: u32 = u32::MAX;
        let mut todo: Vec<Frame> = Vec::new();
        let (a, b) = if whole {
            nodes.child_range(top)
        } else {
            (0, 0)
        };
        todo.push(Frame {
            a,
            b,
            owner: 0,
            depth: 0,
            within: 0,
            step: NO_STEP,
            history: whole && in_history(nodes, top),
            here,
        });
        let mut seen = 0usize;
        while let Some(f) = todo.pop() {
            seen += (f.b - f.a) as usize;
            if seen > nodes.len() {
                return Err(StoreError::RunawayWalk(top));
            }
            let mut beside = Beside::default();
            let mut objects: Vec<(NodeId, i64, i64)> = Vec::new();
            let mut solid = false;
            let mut data: Vec<&[u8]> = Vec::new();
            for id in f.a..f.b {
                stop.check_at(id as usize);
                let name = nodes.name_bytes(id);
                if nodes.is_dir(id) {
                    beside.folder(name);
                    if name.len() > 5 && name[name.len() - 5..].eq_ignore_ascii_case(b"_data") {
                        data.push(&name[..name.len() - 5]);
                    }
                    let own = &mut chosen.list[f.owner as usize].own;
                    own.folders += 1;
                    if let Some(m) = finder.folder(name) {
                        own.mark(m, f.depth);
                    } else if name.first().is_some_and(u8::is_ascii_digit) && material::dated(name)
                    {
                        own.mark(Mark::Dated, f.depth);
                    }
                    let (within, step) = if material::numbered_step(name) {
                        steps.push((f.owner, f.depth, false));
                        (2, steps.len() as u32 - 1)
                    } else if f.within > 1 {
                        (f.within - 1, f.step)
                    } else {
                        (0, NO_STEP)
                    };
                    let (a, b) = nodes.child_range(id);
                    if a < b {
                        let own = chosen.at.get(&id);
                        todo.push(Frame {
                            a,
                            b,
                            owner: own.copied().unwrap_or(f.owner),
                            depth: own.map_or(f.depth.saturating_add(1), |_| 0),
                            within,
                            step,
                            history: f.history || material::history(name),
                            here: places.get(&id).copied().or(f.here),
                        });
                    }
                    continue;
                }
                let own = &mut chosen.list[f.owner as usize].own;
                let ext = nodes.ext(id);
                if let Some(m) = finder.file(name, ext) {
                    own.mark(m, f.depth);
                }
                if nodes.flags(id).intersects(Flags::HARDLINK_DUP) {
                    own.linked += 1;
                    continue;
                }
                if nodes.kind(id) != Kind::File {
                    continue;
                }
                let (size, alloc) = (nodes.size(id), nodes.alloc(id));
                let how = how
                    .get(ext as usize)
                    .copied()
                    .unwrap_or(How::Is(Material::Unknown));
                if f.history {
                    own.file(Material::History, size, alloc);
                    each(id, f.owner, Material::History);
                    continue;
                }
                let mut m = how.tell(size, name);
                match m {
                    Material::Weights => {
                        let state = material::optimizer(name);
                        let step = material::numbered_step(name);
                        if state {
                            own.mark(Mark::TrainState, f.depth);
                        }
                        if state || step || f.within > 0 {
                            m = Material::Checkpoint;
                        }
                        if f.within > 0 {
                            steps[f.step as usize].2 = true;
                        } else if step {
                            own.mark(Mark::Step, f.depth);
                        }
                    }
                    Material::Picture | Material::Video
                        if own.looked < NAMES || id.is_multiple_of(16) =>
                    {
                        own.looked += 1;
                        match material::named(name) {
                            Named::Camera => own.camera += 1,
                            Named::Time => own.timed += 1,
                            Named::Other => {}
                        }
                    }
                    Material::Model3d => solid = true,
                    _ if material::tensorboard(name) => m = Material::TrainLog,
                    _ => m = told_by_place(m, f.here),
                }
                if m == Material::Unknown {
                    *chosen.untold.entry(ext).or_default() += size;
                }
                if how == How::Obj {
                    objects.push((id, size, alloc));
                    continue;
                }
                own.file(m, size, alloc);
                each(id, f.owner, m);
                if alloc >= LARGE {
                    chosen.large.push(Large {
                        node: id,
                        owner: f.owner,
                        material: m,
                    });
                }
            }
            let own = &mut chosen.list[f.owner as usize].own;
            for m in beside.marks() {
                own.mark(m, f.depth);
            }
            // a Unity game: `<name>.exe` beside `<name>_Data`
            let unity = !data.is_empty()
                && (f.a..f.b).map(|id| nodes.name_bytes(id)).any(|n| {
                    n.len() > 4
                        && n[n.len() - 4..].eq_ignore_ascii_case(b".exe")
                        && data
                            .iter()
                            .any(|d| d.eq_ignore_ascii_case(&n[..n.len() - 4]))
                });
            if unity {
                own.mark(Mark::GameRuntime, f.depth);
            }
            for (id, size, bytes) in objects {
                let m = if solid {
                    Material::Model3d
                } else {
                    Material::Build
                };
                own.file(m, size, bytes);
                each(id, f.owner, m);
            }
        }
        for (owner, depth, holds) in steps {
            if holds {
                chosen.list[owner as usize].own.mark(Mark::Step, depth);
            }
        }
        // from the smallest up
        for p in &mut chosen.list {
            p.all = p.own.clone();
        }
        for i in (1..chosen.list.len()).rev() {
            let Some(above) = chosen.list[i].above else {
                continue;
            };
            let (before, rest) = chosen.list.split_at_mut(i);
            before[above as usize].all.add(&rest[0].all, rest[0].far);
        }
        Ok(chosen)
    }

    /// The extensions that most of what isn't told has, at most three: such as a person can read.
    pub fn untold(&self, nodes: &Nodes) -> Vec<Box<str>> {
        let all: i64 = self.untold.values().sum();
        let table = nodes.ext_table();
        let mut list: Vec<(i64, &str)> = self
            .untold
            .iter()
            .filter(|(_, size)| **size * 10 >= all && **size > 0)
            .filter_map(|(ext, size)| Some((*size, &**table.get(*ext as usize)?)))
            .filter(|(_, e)| e.chars().count() <= 12 && e.chars().all(char::is_alphanumeric))
            .collect();
        list.sort_by_key(|(size, e)| (std::cmp::Reverse(*size), *e));
        list.iter()
            .take(3)
            .map(|(_, e)| format!(".{e}").into())
            .collect()
    }

    /// Takes a file out of the counts of the folders it lies in.
    pub fn without(&mut self, nodes: &Nodes, f: Large) {
        let (size, bytes) = (nodes.size(f.node), nodes.alloc(f.node));
        let out = |t: &mut Tally| {
            t.sizes[f.material as usize] -= size;
            t.bytes[f.material as usize] -= bytes;
            t.files[f.material as usize] -= 1;
        };
        out(&mut self.list[f.owner as usize].own);
        let mut at = Some(f.owner);
        while let Some(i) = at {
            let p = &mut self.list[i as usize];
            out(&mut p.all);
            at = p.above;
        }
    }
}

/// What the known places say of files in them that nothing else is known of.
fn places(found: Option<&Found>) -> HashMap<NodeId, Material> {
    let mut out = HashMap::new();
    let Some(f) = found else { return out };
    for (n, h) in f.sure() {
        let r = &f.lib.rules[h.rule as usize];
        // (of several the one that is more particular)
        if let Some(m) = r.unknown
            && (!r.generic || !out.contains_key(&n))
        {
            out.insert(n, m);
        }
    }
    out
}

fn told_by_place(m: Material, here: Option<Material>) -> Material {
    match m {
        Material::Unknown | Material::NoExtension => here.unwrap_or(m),
        m => m,
    }
}

fn in_history(nodes: &Nodes, node: NodeId) -> bool {
    node != 0
        && std::iter::once(node)
            .chain(nodes.ancestors(node))
            .any(|n| material::history(nodes.name_bytes(n)))
}

/// Which folders get a profile.
fn choose(nodes: &Nodes, top: NodeId, below: Below<'_>) -> Profiles {
    let mut out = Profiles {
        list: Vec::new(),
        large: Vec::new(),
        untold: HashMap::new(),
        at: HashMap::new(),
    };
    let add = |out: &mut Profiles, node: NodeId, above: Option<u32>, far: u8| {
        out.at.insert(node, out.list.len() as u32);
        out.list.push(Profile {
            node,
            above,
            far,
            all: Tally::new(),
            own: Tally::new(),
        });
    };
    add(&mut out, top, None, 0);
    if top != 0 && !nodes.is_dir(top) {
        return out;
    }
    let both = |n: NodeId| {
        if n == 0 {
            nodes.roots().fold((0, 0), |s, r| {
                let e = nodes.effective_size(r);
                (s.0 + e.0, s.1 + e.1)
            })
        } else {
            nodes.effective_size(n)
        }
    };
    let (size, alloc) = both(top);
    let logical = logical(size, alloc);
    let of = |n: NodeId| {
        let (s, a) = both(n);
        if logical { s } else { a }
    };
    if below.most > 0 {
        let least = match below.least {
            0 => 0,
            n => of(top) / n,
        };
        let mut heap = BinaryHeap::new();
        let open = |heap: &mut BinaryHeap<(i64, std::cmp::Reverse<NodeId>)>, n: NodeId| {
            for c in nodes.children(n) {
                if nodes.is_dir(c) && of(c) >= least {
                    heap.push((of(c), std::cmp::Reverse(c)));
                }
            }
        };
        open(&mut heap, top);
        while out.list.len() <= below.most
            && let Some((_, std::cmp::Reverse(n))) = heap.pop()
        {
            let above = out.at.get(&(nodes.parent(n).max(0) as NodeId)).copied();
            add(&mut out, n, above.or(Some(0)), 1);
            open(&mut heap, n);
        }
    }
    let mut also: Vec<NodeId> = below
        .also
        .iter()
        .copied()
        .filter(|&n| n != top && (n as usize) < nodes.len() && nodes.is_dir(n))
        .collect();
    also.sort_by_key(|&n| nodes.depth(n));
    for n in also {
        if out.at.contains_key(&n) {
            continue;
        }
        let mut up = nodes.ancestors(n).chain([0]);
        let found = up
            .by_ref()
            .enumerate()
            .find_map(|(i, a)| Some((i, *out.at.get(&a)?)));
        if let Some((far, above)) = found {
            add(
                &mut out,
                n,
                Some(above),
                far.saturating_add(1).min(255) as u8,
            );
        }
    }
    out
}
