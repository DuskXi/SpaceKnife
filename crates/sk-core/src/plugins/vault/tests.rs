use super::system::Pretend;
use super::*;

fn vault(of: Copy, dir: &Path, store: &Pretend) -> Vault {
    let v = Vault::new(of, dir.to_owned());
    v.with(Box::new(store.clone())).cheap()
}

#[test]
fn where_a_key_can_go() {
    let tmp = tempfile::tempdir().unwrap();
    let store = Pretend::default();
    let none = Pretend {
        missing: true,
        ..Pretend::default()
    };
    use Kept::*;
    for (of, store, offers, usual) in [
        (Copy::Installed, &store, vec![System], System),
        (
            Copy::Portable,
            &store,
            vec![System, Sealed, File, Memory],
            System,
        ),
        // never a file nobody chose
        (Copy::Installed, &none, vec![Sealed, File, Memory], Memory),
        (Copy::Portable, &none, vec![Sealed, File, Memory], Memory),
        (Copy::Isolated, &none, vec![File, Sealed, Memory], File),
    ] {
        let v = vault(of, &tmp.path().join(format!("{of:?}")), store);
        let (there, why) = v.offers();
        assert_eq!(there, offers, "{of:?}");
        assert_eq!(
            why.is_empty(),
            there.contains(&System) || of == Copy::Isolated
        );
        assert_eq!(v.place(&there), usual);
        v.choose(Memory).unwrap();
        let again = vault(of, &tmp.path().join(format!("{of:?}")), store);
        let kept = if there.contains(&Memory) {
            Memory
        } else {
            usual
        };
        assert_eq!(again.place(&there), kept, "remembered, where it can be had");
    }
}

#[test]
fn each_place_keeps_its_own() {
    let tmp = tempfile::tempdir().unwrap();
    let store = Pretend::default();
    let v = vault(Copy::Portable, tmp.path(), &store);
    v.seal("öffne dich").unwrap();
    let text = |r: Result<Option<String>, Fail>| r.unwrap();
    for (n, place) in Kept::ALL.into_iter().enumerate() {
        assert!(!v.has(place, "a.b/k") && text(v.get(place, "a.b/k")).is_none());
        v.set(place, "a.b/k", &format!("one {n}")).unwrap();
        v.set(place, "a.b/k", &format!("two {n}")).unwrap();
        v.set(place, "a.c/k", "other").unwrap();
    }
    for (n, place) in Kept::ALL.into_iter().enumerate() {
        assert_eq!(text(v.get(place, "a.b/k")), Some(format!("two {n}")));
        v.forget_in(place, "a.b/k").unwrap();
        v.forget_in(place, "a.b/k").unwrap();
        assert!(!v.has(place, "a.b/k") && v.has(place, "a.c/k"));
    }
    // another start: what was only for the run is gone, the passphrase has to be typed again
    let v = vault(Copy::Portable, tmp.path(), &store);
    assert!(!v.has(Kept::Memory, "a.c/k") && v.has(Kept::Sealed, "a.c/k"));
    assert!(matches!(v.get(Kept::Sealed, "a.c/k"), Err(Fail::Locked)));
    assert!(matches!(v.set(Kept::Sealed, "x/k", "1"), Err(Fail::Locked)));
    assert!(!v.unlock("offne dich").unwrap() && v.sealed() == (true, true));
    assert!(v.unlock("öffne dich").unwrap() && v.sealed() == (true, false));
    assert_eq!(text(v.get(Kept::Sealed, "a.c/k")).as_deref(), Some("other"));
    assert_eq!(text(v.get(Kept::File, "a.c/k")).as_deref(), Some("other"));
    #[cfg(unix)]
    for file in [v.plain_file(), v.sealed_file()] {
        use std::os::unix::fs::PermissionsExt as _;
        let mode = std::fs::metadata(&file).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
    }
    v.forget("a.c/k").unwrap();
    assert!(Kept::ALL.iter().all(|k| !v.has(*k, "a.c/k")));
    assert!(!v.plain_file().exists() && store.keys.lock().is_empty());
}

/// It looks as if there were a store, and it takes nothing: said, with the other places to choose
/// from; nothing is put anywhere else by itself.
#[test]
fn a_store_that_refuses() {
    let tmp = tempfile::tempdir().unwrap();
    let store = Pretend::default();
    *store.refuses.lock() = Some("the store is locked".into());
    let v = vault(Copy::Installed, tmp.path(), &store);
    assert_eq!(v.offers().0, [Kept::System]);
    assert!(v.set(Kept::System, "a.b/k", "1").is_err());
    assert_eq!(
        v.offers(),
        (Kept::ALL.to_vec(), "the store is locked".into())
    );
    assert_eq!(v.place(&v.offers().0), Kept::System);
    assert!(Kept::ALL.iter().all(|k| !v.has(*k, "a.b/k")));
    *store.refuses.lock() = None;
    v.set(Kept::System, "a.b/k", "1").unwrap();
    assert_eq!(v.offers().0, [Kept::System]);
}

/// The file says which keys there are, not what they are; nothing in it can be moved or changed.
#[test]
fn what_the_sealed_file_gives_away() {
    let tmp = tempfile::tempdir().unwrap();
    let v = vault(Copy::Portable, tmp.path(), &Pretend::default());
    v.seal("passphrase").unwrap();
    v.set(Kept::Sealed, "a.b/k", "sk-secret-1").unwrap();
    v.set(Kept::Sealed, "a.b/l", "sk-secret-1").unwrap();
    let read = || std::fs::read_to_string(v.sealed_file()).unwrap();
    let before: Value = serde_json::from_str(&read()).unwrap();
    assert!(!read().contains("sk-secret") && !read().contains("passphrase"));
    assert_ne!(
        before["keys"]["a.b/k"], before["keys"]["a.b/l"],
        "a nonce each"
    );
    assert_eq!(v.sealed_names(), ["a.b/k", "a.b/l"]);
    let write = |s: &Value| std::fs::write(v.sealed_file(), s.to_string()).unwrap();
    // one in the other's place, one with a bit turned
    let mut other = before.clone();
    other["keys"]["a.b/k"] = before["keys"]["a.b/l"].clone();
    write(&other);
    assert_eq!(v.get(Kept::Sealed, "a.b/k").unwrap(), None);
    let text = before["keys"]["a.b/k"].as_str().unwrap();
    let turned = if text.starts_with('A') { "B" } else { "A" };
    other["keys"]["a.b/k"] = format!("{turned}{}", &text[1..]).into();
    write(&other);
    assert_eq!(v.get(Kept::Sealed, "a.b/k").unwrap(), None);
    // one that would take all the memory there is; one of a later program; rubbish: errors, and the
    // file stays what it is
    for (field, value) in [
        (
            "cost",
            serde_json::json!({"memory": 1u32 << 31, "passes": 1}),
        ),
        ("format", 2.into()),
        ("salt", "?".into()),
    ] {
        let mut odd = before.clone();
        odd[field] = value;
        write(&odd);
        assert!(v.unlock("passphrase").is_err(), "{field}");
        assert!(v.seal("another one").is_err(), "{field}");
        assert_eq!(serde_json::from_str::<Value>(&read()).unwrap(), odd);
    }
    // what a guess costs outside of tests
    const { assert!(sealed::COST.memory >= 19 << 10 && sealed::COST.passes >= 2) };
}

/// Copies don't see each other's, but can all be cleaned up from any of them.
#[test]
fn copies_on_one_computer() {
    let tmp = tempfile::tempdir().unwrap();
    let store = Pretend::default();
    let (a, b) = (tmp.path().join("a"), tmp.path().join("b"));
    let (one, two) = (
        vault(Copy::Portable, &a, &store),
        vault(Copy::Portable, &b, &store),
    );
    let installed = vault(Copy::Installed, &tmp.path().join("c"), &store);
    for (v, key) in [(&one, "1"), (&two, "2"), (&installed, "3")] {
        v.set(Kept::System, "a.b/k", key).unwrap();
    }
    for (v, key) in [(&one, "1"), (&two, "2"), (&installed, "3")] {
        assert_eq!(v.get(Kept::System, "a.b/k").unwrap().as_deref(), Some(key));
    }
    // the folder is moved: the same copy; another computer: nothing there
    let moved = tmp.path().join("moved");
    std::fs::rename(&a, &moved).unwrap();
    assert!(vault(Copy::Portable, &moved, &store).has(Kept::System, "a.b/k"));
    assert!(!vault(Copy::Portable, &moved, &Pretend::default()).has(Kept::System, "a.b/k"));
    // its folder deleted, its key still there; somebody else's entry is not ours
    std::fs::remove_dir_all(&moved).unwrap();
    store.set("Another program/x", "4").unwrap();
    assert_eq!(two.forget_everything().unwrap(), 3);
    let left: Vec<String> = store.keys.lock().keys().cloned().collect();
    assert_eq!(left, ["Another program/x"]);
}

/// The user's own credential store, by hand: `cargo test -p sk-core the_real_store -- --ignored`.
#[test]
#[ignore]
fn the_real_store() {
    let v = system::TheSystems;
    let name = format!("{} (test)/a.b/k", system::PREFIX);
    v.there().unwrap();
    assert!(!v.has(&name));
    v.set(&name, "one").unwrap();
    v.set(&name, "zwei ü").unwrap();
    assert!(v.has(&name) && v.all().unwrap().contains(&name));
    assert_eq!(v.get(&name).as_deref(), Some("zwei ü"));
    v.delete(&name).unwrap();
    v.delete(&name).unwrap();
    assert!(!v.has(&name) && v.get(&name).is_none() && !v.all().unwrap().contains(&name));
}
