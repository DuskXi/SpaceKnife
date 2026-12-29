//! Taking whole trees of other stores in below a root (`Appender::graft`): what a scan of several
//! drives does with a drive's `$MFT`, and what putting open scans together does.

use std::collections::BTreeMap;

use sk_store::testing::{
    Rng, all_names, check_invariants, d, f, facts, find, random_store, relist_from_spec, scan_spec,
};
use sk_store::{Flags, Kind, NodeId, Nodes, Store, StoreError, StoreOptions, Times, mutate};

/// A store with these roots, none listed yet.
fn roots(names: &[&str], opts: StoreOptions) -> (Store, Vec<NodeId>) {
    let s = Store::with_options(opts);
    let ids = {
        let mut app = s.appender();
        names
            .iter()
            .map(|n| {
                app.add_root(n.as_bytes(), Kind::Dir, Flags::PENDING, Times::default())
                    .unwrap()
            })
            .collect()
    };
    (s, ids)
}

/// The facts of a one-rooted store as they are below a root of another name.
fn below(nodes: &Nodes, root: &str) -> BTreeMap<String, [i64; 8]> {
    let own = nodes.name(1).into_owned();
    let name = |k: String| format!("{root}{}", &k[own.len()..]);
    facts(nodes)
        .into_iter()
        .map(|(k, v)| (name(k), v))
        .collect()
}

fn copy(s: &Store) -> Store {
    let (to, r) = roots(&["/root"], StoreOptions::default());
    to.appender().graft(&[(1, r[0])], s.clone()).unwrap();
    to
}

#[test]
fn trees_side_by_side_are_the_same_trees() {
    for seed in 0..60 {
        let mut rng = Rng::new(seed);
        let parts: Vec<Store> = (0..3)
            .map(|k| random_store(seed * 10 + k, 1 + rng.below(60) as usize))
            .collect();
        let want: BTreeMap<String, [i64; 8]> = parts
            .iter()
            .zip(["/a", "/b", "/c"])
            .flat_map(|(p, r)| below(&p.read(), r))
            .collect();
        // narrow offsets that must widen on the way, and small chunks
        let opts = StoreOptions {
            off_narrow_limit: if seed % 2 == 0 { 300 } else { 1 << 32 },
            ..StoreOptions::default()
        };
        let (all, ids) = roots(&["/a", "/b", "/c"], opts);
        let mut order = vec![0, 1, 2];
        order.rotate_left(rng.below(3) as usize);
        for i in order {
            let alone = rng.chance(0.5);
            let part = if alone {
                copy(&parts[i])
            } else {
                parts[i].clone()
            };
            let before = all.read().len();
            let first = all.appender().graft(&[(1, ids[i])], part).unwrap();
            assert_eq!(first as usize, before);
            check_invariants(&all.read()).unwrap();
        }
        let r = all.read();
        assert_eq!(facts(&r), want, "seed {seed}");
        // the whole name image can be walked (the name index does)
        let names: Vec<Vec<u8>> = {
            let mut out = Vec::new();
            let mut a = 0;
            while (a as usize) < r.len() {
                let run = r.names_run(a, r.len() as NodeId);
                a = run.stop;
                out.extend(run.run.split(|&b| b == 0).skip(1).map(<[u8]>::to_vec));
            }
            out
        };
        assert_eq!(names, all_names(&r), "seed {seed}");
        drop(r);
        // what was only borrowed is as it was
        for p in &parts {
            check_invariants(&p.read()).unwrap();
        }
    }
}

#[test]
fn it_goes_on_like_any_store() {
    let a = d([("x", d([("one", f(5)), ("two", f(7))])), ("y", f(1))]);
    let mut b = d([("x", d([("three", f(50))])), ("z", d([("w", f(9))]))]);
    let (all, ids) = roots(&["/a", "/b"], StoreOptions::default());
    all.appender()
        .graft(&[(1, ids[1])], scan_spec(&b, "/b", 2))
        .unwrap();
    // the other root is listed after that, as a hard scan next to an MFT read does
    {
        let part = scan_spec(&a, "/a", 1);
        all.appender().graft(&[(1, ids[0])], part).unwrap();
    }
    // a change on disk below a grafted root, then a compaction
    b.get_mut("x")
        .unwrap()
        .children_mut()
        .push(("four".into(), f(60)));
    let x = {
        let r = all.read();
        let below = |root, name: &str| r.children(root).find(|&c| r.name(c) == name).unwrap();
        below(ids[1], "x")
    };
    relist_from_spec(&mut all.write(), x, b.get("x").unwrap());
    let r = all.read();
    check_invariants(&r).unwrap();
    assert_eq!(r.tot_size(0), 13 + 119);
    assert_eq!(r.tot_size(ids[0]), 13);
    let before = facts(&r);
    assert!(r.gone() > 0);
    drop(r);
    mutate::compact(&all.read()).unwrap();
    assert_eq!(facts(&all.read()), before);
    // a tree with rows that are GONE can be taken in as well
    let (more, m) = roots(&["/b", "/a"], StoreOptions::default());
    let gone = all.read().gone();
    more.appender().graft(&[(1, m[1]), (2, m[0])], all).unwrap();
    let r = more.read();
    assert_eq!(r.gone(), gone);
    check_invariants(&r).unwrap();
    assert_eq!(facts(&r), before);
    assert!(find(&r, "x/four") > 0);
}

#[test]
fn an_empty_and_an_unreadable_root() {
    let (all, ids) = roots(&["/a", "/b"], StoreOptions::default());
    all.appender()
        .graft(&[(1, ids[0])], scan_spec(&d([]), "/a", 1))
        .unwrap();
    let denied = roots(&["/b"], StoreOptions::default()).0;
    denied.appender().mark(1, Flags::ACCESS_DENIED);
    denied.appender().clear(1, Flags::PENDING);
    all.appender().graft(&[(1, ids[1])], denied).unwrap();
    let r = all.read();
    assert!(!r.flags(ids[0]).intersects(Flags::PENDING));
    assert!(r.flags(ids[1]).contains(Flags::ACCESS_DENIED));
    check_invariants(&r).unwrap();
}

#[test]
fn a_graft_that_does_not_fit_changes_nothing() {
    let one = || scan_spec(&d([("x", f(3))]), "/o", 1);
    let (all, ids) = roots(&["/a", "/b"], StoreOptions::default());
    all.appender().graft(&[(1, ids[0])], one()).unwrap();
    let before = facts(&all.read());
    let listed = all.appender().graft(&[(1, ids[0])], one());
    assert_eq!(listed, Err(StoreError::AlreadyListed(ids[0])));
    for bad in [vec![], vec![(1, ids[1]), (1, ids[1])], vec![(2, ids[1])]] {
        let got = all.appender().graft(&bad, one());
        assert!(matches!(got, Err(StoreError::Inconsistent(_))), "{bad:?}");
    }
    let nowhere = all.appender().graft(&[(1, 99)], one());
    assert_eq!(nowhere, Err(StoreError::NotInStore(99)));
    assert_eq!(facts(&all.read()), before);
}

#[test]
fn readers_go_on_meanwhile() {
    let (all, ids) = roots(&["/a", "/b"], StoreOptions::default());
    let part = random_store(5, 3000);
    let stop = std::sync::atomic::AtomicBool::new(false);
    std::thread::scope(|s| {
        for _ in 0..3 {
            s.spawn(|| {
                while !stop.load(std::sync::atomic::Ordering::Relaxed) {
                    let r = all.read();
                    // all of it at once, or nothing
                    for root in r.roots() {
                        let n = r.children(root).count();
                        assert!(n == 0 || n == part.read().children(1).count());
                        for c in r.children(root) {
                            assert_eq!(r.parent(c), root as i32);
                            assert!(!r.name(c).is_empty());
                        }
                    }
                }
            });
        }
        for id in ids {
            std::thread::sleep(std::time::Duration::from_millis(5));
            all.appender().graft(&[(1, id)], part.clone()).unwrap();
        }
        std::thread::sleep(std::time::Duration::from_millis(5));
        stop.store(true, std::sync::atomic::Ordering::Relaxed);
    });
    check_invariants(&all.read()).unwrap();
}
