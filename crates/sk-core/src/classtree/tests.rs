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
