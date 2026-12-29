use std::time::SystemTime;

use sk_identify::kinds::KINDS;

use super::*;
use crate::classes::ClassTable;

fn file(dir: &Path, name: &str, bytes: &[u8]) -> PathBuf {
    let p = dir.join(name);
    std::fs::write(&p, bytes).unwrap();
    p
}

/// Reads as [`one`] does, with nothing remembered.
fn fresh(path: &Path) -> (Key, Ends) {
    match open::read(path, |_| None) {
        Ok(open::Read::Fresh(key, ends, _)) => (key, ends),
        Ok(open::Read::Known(_)) => panic!("nothing is known"),
        Err((state, said)) => panic!("{state} {said}"),
    }
}

#[test]
fn only_the_two_ends_are_read() {
    let dir = tempfile::tempdir().unwrap();
    let mut bytes = vec![b'm'; 50_000];
    bytes[..4096].fill(b'a');
    bytes[50_000 - 4096..].fill(b'z');
    let (_, ends) = fresh(&file(dir.path(), "big", &bytes));
    assert_eq!(ends.head, vec![b'a'; 4096]);
    assert_eq!(ends.tail.as_deref(), Some(&[b'z'; 4096][..]));
    assert_eq!(ends.size, 50_000);
    let (_, ends) = fresh(&file(dir.path(), "small", b"few"));
    assert_eq!((ends.head.as_slice(), &ends.tail), (&b"few"[..], &None));
    assert_eq!(ends.sample().tail, b"few");
}

#[test]
fn a_file_is_remembered_until_it_changes() {
    let dir = tempfile::tempdir().unwrap();
    let path = file(dir.path(), "a.bin", b"first contents");
    let (key, _) = fresh(&path);
    let guess = sk_identify::identify(&Sample::of(b"first contents"), "bin", |x| {
        MODEL.get().scores(x)
    });
    let found = (guess, Arc::new(Details::default()));
    let known = |k: &Key| (*k == key).then(|| found.clone());
    assert!(matches!(open::read(&path, known), Ok(open::Read::Known(_))));
    // another name for it is the same file
    let moved = dir.path().join("b.bin");
    std::fs::rename(&path, &moved).unwrap();
    assert!(matches!(
        open::read(&moved, known),
        Ok(open::Read::Known(_))
    ));
    // as long as before, written later
    std::fs::write(&moved, b"other contents").unwrap();
    let later = SystemTime::now() + Duration::from_secs(5);
    let f = std::fs::File::options().write(true).open(&moved).unwrap();
    f.set_modified(later).unwrap();
    drop(f);
    assert!(matches!(
        open::read(&moved, known),
        Ok(open::Read::Fresh(..))
    ));

    let mut memory = Memory::default();
    for n in 0..REMEMBERED as u64 + 10 {
        memory.put(Key { size: n, ..key }, "", found.clone());
    }
    assert_eq!(memory.known.len(), REMEMBERED);
    assert!(memory.get(&Key { size: 9, ..key }, "").is_none());
    assert!(memory.get(&Key { size: 10, ..key }, "").is_some());
    assert!(memory.get(&Key { size: 10, ..key }, "txt").is_none());
}

#[test]
fn the_model_is_let_go() {
    let keeper: &'static Keeper = Box::leak(Box::new(Keeper::new(Duration::from_millis(80))));
    let weak = Arc::downgrade(&keeper.get());
    assert!(weak.upgrade().is_some(), "kept for the next file");
    let end = Instant::now() + Duration::from_secs(20);
    while weak.upgrade().is_some() {
        assert!(Instant::now() < end, "still there");
        std::thread::sleep(Duration::from_millis(20));
    }
    keeper.get(); // and loaded again
}

#[test]
fn what_may_not_be_opened() {
    for bad in [
        "",
        "a.txt",
        "..",
        "\\\\.\\pipe\\x",
        "\\\\.\\C:",
        "\\\\.\\PhysicalDrive0",
        "/dev/null",
        "/proc/self/mem",
    ] {
        if cfg!(target_os = "macos") && bad.starts_with('/') {
            continue; // opened, and found not to be a plain file
        }
        assert!(!open::plain(Path::new(bad)), "{bad}");
    }
    #[cfg(windows)]
    {
        for bad in [
            r"\\server\pipe\x",
            r"\\?\UNC\server\PIPE\x",
            r"\\?\GLOBALROOT\Device\Null",
            r"C:a.txt",
        ] {
            assert!(!open::plain(Path::new(bad)), "{bad}");
        }
        for good in [r"C:\a.txt", r"\\server\share\a.txt", r"\\?\C:\a.txt"] {
            assert!(open::plain(Path::new(good)), "{good}");
        }
    }
    #[cfg(unix)]
    assert!(open::plain(Path::new("/home/lenny/a.txt")));
}

#[test]
fn types_and_classes_go_together() {
    let table = ClassTable::builtin();
    let mut apart = Vec::new();
    for k in KINDS {
        assert!(
            table.index_of(k.class).is_some(),
            "{}: no class {}",
            k.id,
            k.class
        );
        assert!(!k.zh.is_empty() && !k.en.is_empty(), "{}", k.id);
        assert!(k.en.is_ascii(), "{}: {}", k.id, k.en);
        assert_eq!(words::class_of(k, &table), k.class, "{}", k.id);
        // a file is not in another class for having been looked at, but where two types share the
        // extension
        let by_ext = k
            .usual_extension()
            .map(|e| table.classes_of(e))
            .unwrap_or_default();
        if !by_ext.is_empty() && !by_ext.contains(&k.class) {
            apart.push(k.id);
        }
    }
    assert_eq!(
        apart,
        ["proteindb", "thumbsdb", "vhdl", "vmsav", "erdas", "vcard"]
    );
}

#[test]
fn the_users_classes_count() {
    let mut classes = ClassTable::builtin().classes().to_vec();
    for c in &mut classes {
        match c.id.as_str() {
            "archive" => c.extensions.retain(|e| e != "iso"),
            "game" => c.extensions = vec!["iso".into(), "ttf".into(), "ts".into()],
            _ => {}
        }
    }
    let table = ClassTable::new(classes).unwrap();
    let class = |id| words::class_of(sk_identify::kinds::by_id(id).unwrap(), &table);
    assert_eq!(class("iso"), "game", "moved");
    assert_eq!(class("ttf"), "game", "added");
    assert_eq!(class("typescript"), "code", "still there as well");
    assert_eq!(class("png"), "image");
    let few = ClassTable::builtin()
        .classes()
        .iter()
        .filter(|c| c.id != "code")
        .cloned()
        .collect();
    let few = ClassTable::new(few).unwrap();
    assert_eq!(
        words::class_of(sk_identify::kinds::by_id("rust").unwrap(), &few),
        "other"
    );
}
