use super::*;
use sk_protocol::classes::ClassEdit;

fn builtin() -> Tree {
    Tree::build(&ClassTable::builtin(), &HashSet::new(), 1)
}

/// Every level adds up: one parent each, no number used twice, a detail for whatever there is.
fn sound(t: &Tree) {
    assert!(t.details() <= MOST, "{}", t.details());
    for c in 0..t.tops() {
        for b in 0..BASES.list.len() {
            let d = t.detail_at(c as u8, b as u8);
            assert_ne!(d, NO_KIND);
            assert_eq!(t.top_of(d), c, "{} of class {c}", t.detail_id(d as usize));
        }
    }
    let mut ids = HashSet::new();
    for i in 0..t.details() {
        assert!(ids.insert(t.detail_id(i)), "{} twice", t.detail_id(i));
    }
    for i in 0..t.mids() {
        // a middle class may share its id with a detail only when that is all it holds
        let id = t.mid_id(i);
        let below: Vec<usize> = (0..t.details()).filter(|&d| t.details[d].up == i).collect();
        assert!(!below.is_empty(), "{id} is empty");
        if ids.contains(&id) {
            assert_eq!(below.len(), 1, "{id}");
            assert_eq!(t.detail_id(below[0]), id);
        }
    }
}

#[test]
fn the_table_and_the_classes_agree() {
    let table = ClassTable::builtin();
    let mut seen = HashSet::new();
    for (top, mids) in table::TOPS {
        for (_, _, _, details) in *mids {
            for (id, _, _, exts) in *details {
                for e in exts.split_whitespace() {
                    assert!(seen.insert(e), ".{e} twice");
                    assert_eq!(table.color_class(e), *top, ".{e} in {top}/{id}");
                }
            }
        }
    }
    // told by what lies beside them or by their size
    let told = ["ts", "mts", "m", "pl", "fs"];
    for class in builtin_classes() {
        for e in &class.extensions {
            assert!(
                seen.contains(e.as_str()) || told.contains(&e.as_str()),
                ".{e}"
            );
        }
    }
    assert_eq!(BASES.mids.len(), 36);
    assert_eq!(BASES.list.len(), 131);
}

#[test]
fn the_built_in_tree() {
    let t = builtin();
    sound(&t);
    let table = ClassTable::builtin();
    let at = |class: &str, b: u8| {
        let c = table.index_of(class).unwrap() as u8;
        t.detail_id(t.detail_at(c, b) as usize)
    };
    assert_eq!(at("code", base_of_ext("rs")), "code/rust");
    assert_eq!(at("data", base_of_ext("safetensors")), "data/weights");
    assert_eq!(at("other", base_of_ext("qzx")), "other/unknown");
    assert_eq!(at("other", base_of_ext("")), "other/no-extension");
    // files a folder takes in
    assert_eq!(at("game", base_of_ext("mp4")), "game/video");
    assert_eq!(at("game", base_of_ext("pak")), "game/packs");
    assert_eq!(at("code", base_of_ext("safetensors")), "code/data");
    assert_eq!(at("code", base_of_ext("docx")), "code/rest");
    assert_eq!(at("exec", base_of_ext("qzx")), "exec/in-other");
}

/// The user's own classes take along what their files are; so does an extension moved to another.
#[test]
fn the_users_classes() {
    let mut edits: Vec<ClassEdit> = builtin_classes()
        .iter()
        .map(|c| ClassEdit {
            id: Some(c.id.clone()),
            name: c.name.clone(),
            extensions: c.extensions.clone(),
            color: String::new(),
            color_light: String::new(),
        })
        .collect();
    for e in &mut edits {
        e.extensions.retain(|x| x != "log" && x != "psd");
        if e.id.as_deref() == Some("doc") {
            e.extensions.push("log".into());
        }
    }
    edits.insert(
        0,
        ClassEdit {
            id: None,
            name: "工作文件".into(),
            extensions: ["psd", "blend", "qzx"].map(String::from).to_vec(),
            color: String::new(),
            color_light: String::new(),
        },
    );
    let table = Arc::new(crate::classes::build(&edits).unwrap());
    let t = Tree::build(&table, &HashSet::new(), 1);
    sound(&t);
    let id = |e: &str| {
        let c = table.index_of(table.color_class(e)).unwrap() as u8;
        t.detail_id(t.detail_at(c, base_of_ext(e)) as usize)
    };
    assert_eq!(id("log"), "doc/log");
    let mine = &table.ids()[0];
    assert_eq!(id("psd"), format!("{mine}/photoshop"));
    assert_eq!(id("blend"), format!("{mine}/model3d"));
    assert_eq!(id("qzx"), format!("{mine}/rest"));
    let shown = t.shown();
    let psd = shown
        .details
        .iter()
        .find(|d| d.id == format!("{mine}/photoshop"))
        .unwrap();
    assert_eq!(shown.mids[psd.up as usize].id, format!("{mine}/design"));
    // a folder given a class says what is in it by the other classes
    let chosen = HashSet::from([mine.clone()]);
    let t = Tree::build(&table, &chosen, 1);
    sound(&t);
    let video = t.detail_at(0, base_of_ext("mp4"));
    assert_eq!(t.detail_id(video as usize), format!("{mine}/in-video"));
}

/// More classes than a byte can tell apart finely: told less finely, and still all there.
#[test]
fn more_than_a_byte_holds() {
    let all: Vec<&str> = BASES.ext.keys().copied().collect();
    // as many classes as a table holds, beside the built-in ones
    let own = builtin_classes().iter().map(|c| ClassEdit {
        id: Some(c.id.clone()),
        name: c.name.clone(),
        extensions: vec![],
        color: String::new(),
        color_light: String::new(),
    });
    let edits: Vec<ClassEdit> = (0..117)
        .map(|i| ClassEdit {
            id: None,
            name: format!("class {i}"),
            extensions: all
                .iter()
                .skip(i)
                .step_by(117)
                .map(|e| (*e).to_owned())
                .collect(),
            color: String::new(),
            color_light: String::new(),
        })
        .chain(own)
        .collect();
    let table = Arc::new(crate::classes::build(&edits).unwrap());
    assert_eq!(table.classes().len(), crate::classes::MAX_CLASSES);
    sound(&Tree::build(&table, &HashSet::new(), 1));
    let every: HashSet<String> = table.ids().iter().cloned().collect();
    sound(&Tree::build(&table, &every, 1));
}

#[test]
fn a_tree_is_made_once() {
    let table = ClassTable::builtin();
    assert!(Arc::ptr_eq(&of(&table), &of(&table)));
}

// --------------------------------------------------------------------------- in a scan

mod scans {
    use std::sync::Arc;

    use sk_protocol::filter_syntax::CompiledVocab;
    use sk_store::testing::{Spec, build_with, d, f, find};
    use sk_store::{NodeId, Store};

    use crate::filter::classes::ClassMap;
    use crate::filter::vocab::platform_vocab;
    use crate::filter::{FilterContext, evaluate};
    use crate::layout::Basis;

    fn names(list: &[&str]) -> Spec {
        Spec::Dir(list.iter().map(|n| ((*n).to_owned(), f(100))).collect())
    }

    fn mixed() -> Store {
        let spec = d([
            ("cpp", names(&["a.cpp", "a.h", "b.c"])),
            ("c", names(&["a.c", "a.h"])),
            ("mac", names(&["a.h", "a.m"])),
            ("maths", names(&["a.m", "a.mat"])),
            (
                "alone",
                names(&["a.m", "a.h", "a.pl", "a.fs", "a.v", "a.cl"]),
            ),
            ("chips", names(&["a.v", "a.sv"])),
            ("shaders", names(&["a.fs", "a.vert", "a.cl"])),
            ("dotnet", names(&["a.fs", "a.fsproj"])),
            ("drawings", names(&["a.obj", "a.mtl"])),
            ("built", names(&["a.obj"])),
            ("qt", names(&["a.ts", "a.qm"])),
            ("web", names(&["a.ts", "a.tsx", "a.qm"])),
            (
                "lib",
                d([
                    (".git", d([])),
                    ("include", d([("lib", names(&["x.h"]))])),
                    ("src", names(&["x.cpp"])),
                    (
                        "node_modules",
                        d([(".bin", d([])), ("p", names(&["i.js", "i.png"]))]),
                    ),
                    ("data", names(&["w.safetensors", "w.qzx"])),
                ]),
            ),
            (
                "other",
                d([
                    ("include", d([("lib", names(&["x.h"]))])),
                    ("src", names(&["x.cpp"])),
                ]),
            ),
            (
                "run",
                d([
                    (
                        "checkpoint-1000",
                        d([
                            ("model.safetensors", f(100)),
                            ("ema", names(&["model.safetensors"])),
                        ]),
                    ),
                    (
                        "final",
                        names(&["model.safetensors", "epoch=3.ckpt", "optimizer.pt"]),
                    ),
                ]),
            ),
            (
                "hub",
                d([
                    ("pytorch_model.bin", f(5 << 20)),
                    ("firmware.bin", f(5 << 20)),
                ]),
            ),
            (
                "next",
                d([("include", names(&["x.h"])), ("src", names(&["x.cpp"]))]),
            ),
        ]);
        build_with(&spec, "D:\\", 1, &[])
    }

    #[test]
    fn a_shared_extension_goes_by_its_neighbours() {
        let store = mixed();
        let nodes = store.read();
        let classes = Basis::for_scan().classes(&nodes);
        let tree = &classes.kinds.tree;
        for (file, want) in [
            ("cpp/a.h", "code/cpp"),
            ("c/a.h", "code/c"),
            ("mac/a.h", "code/objc"),
            ("mac/a.m", "code/objc"),
            ("maths/a.m", "code/matlab"),
            ("alone/a.pl", "code/other-code"),
            ("alone/a.fs", "code/other-code"),
            ("alone/a.v", "code/other-code"),
            ("chips/a.v", "code/hardware"),
            ("shaders/a.fs", "code/shader"),
            ("shaders/a.cl", "code/shader"),
            ("dotnet/a.fs", "code/functional"),
            ("drawings/a.obj", "other/model3d"),
            ("built/a.obj", "code/native"),
            ("qt/a.ts", "code/other-code"),
            ("web/a.ts", "code/typescript"),
            // beside it, and further up only in a project
            ("next/include/x.h", "code/cpp"),
            ("lib/include/lib/x.h", "code/cpp"),
            ("other/include/lib/x.h", "code/c-header"),
            // what lies in a project
            ("lib/node_modules/p/i.png", "code/installed"),
            ("lib/node_modules/p/i.js", "code/installed"),
            ("lib/data/w.safetensors", "data/weights"),
            // by names: what a run saved, what a library calls a model
            ("run/checkpoint-1000/model.safetensors", "data/checkpoint"),
            (
                "run/checkpoint-1000/ema/model.safetensors",
                "data/checkpoint",
            ),
            ("run/final/model.safetensors", "data/weights"),
            ("run/final/epoch=3.ckpt", "data/checkpoint"),
            ("run/final/optimizer.pt", "data/checkpoint"),
            ("hub/pytorch_model.bin", "data/weights"),
            ("hub/firmware.bin", "other/unknown"),
            ("lib/data/w.qzx", "code/rest"),
        ] {
            let d = classes.detail_of(&nodes, find(&nodes, file));
            assert_eq!(tree.detail_id(d as usize), want, "{file}");
        }
    }

    #[test]
    fn neighbours_after_a_folder_was_listed_again() {
        use sk_store::testing::listing_of;
        let store = mixed();
        let basis = Basis::for_scan();
        let told = |file: &str| {
            let nodes = store.read();
            let classes = basis.classes(&nodes);
            let d = classes.detail_of(&nodes, find(&nodes, file));
            classes.kinds.tree.detail_id(d as usize)
        };
        let relist = |path: &str, kids: Spec| {
            let folder = find(&store.read(), path);
            let mut w = store.write();
            let batch = listing_of(kids.children(), 1, &mut |e| w.ext_id(e));
            sk_store::mutate::relist(&mut w, folder, &batch).unwrap();
        };
        assert_eq!(told("next/include/x.h"), "code/cpp");
        // the folder above has another row now, with what was in it
        relist("", d([("next", d([])), ("c", d([]))]));
        assert_eq!(told("next/include/x.h"), "code/cpp");
        relist("next/src", names(&["x.c"]));
        assert_eq!(told("c/a.h"), "code/c");
        relist("c", names(&["a.h", "a.cpp"]));
        assert_eq!(told("c/a.h"), "code/cpp");
    }

    #[test]
    fn filters_of_every_level() {
        let store = mixed();
        let nodes = store.read();
        let map = ClassMap::active();
        let tree = crate::classtree::of(&map.full_table());
        let vocab = CompiledVocab::new(platform_vocab(map.classes(), "zh-CN", &tree));
        let mut ctx = FilterContext::current();
        ctx.folder_classes = Some(Arc::new(crate::pathclass::FolderClasses::new()));
        let hits = |text: &str| -> Vec<NodeId> {
            let normal = vocab.parse(text, None).normal.expect(text);
            let r = evaluate(&nodes, &normal, &ctx);
            let file = |&i: &NodeId| !nodes.is_dir(i) && r.count[i as usize] > 0;
            (1..nodes.len() as NodeId).filter(file).collect()
        };
        // a level holds what the ones in it hold, and nothing twice
        for top in map.ids() {
            let all = hits(&format!(":class:{top}"));
            let of = |level: u8| {
                let words = tree.words(true);
                let ids = words
                    .into_iter()
                    .filter(|k| k.class_id == *top && k.level == level);
                let mut found: Vec<NodeId> = ids
                    .flat_map(|k| hits(&format!(":class:{}", k.id)))
                    .collect();
                found.sort_unstable();
                found
            };
            assert_eq!(of(2), all, "{top}");
            assert_eq!(of(3), all, "{top}");
        }
        let at = |files: &[&str]| {
            let mut ids: Vec<NodeId> = files.iter().map(|p| find(&nodes, p)).collect();
            ids.sort_unstable();
            ids
        };
        assert_eq!(
            hits(":class:代码/开发/C"),
            at(&["c/a.c", "c/a.h", "cpp/b.c"])
        );
        assert_eq!(
            hits(":class:other/model3d"),
            at(&["drawings/a.obj", "drawings/a.mtl"])
        );
        let packages = hits(":class:code/packages");
        assert_eq!(packages, hits(":class:代码/开发/依赖包"));
        assert_eq!(packages.len(), 2);
    }
}
