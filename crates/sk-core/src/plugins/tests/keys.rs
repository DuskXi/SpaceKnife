//! Where users keep their keys (docs/plugins.md, section 7.3).

use super::super::vault::system::{Pretend, Store as _};
use super::super::vault::{Copy, Kept};
use super::*;

const ID: &str = "lenny.page";

fn manifest() -> String {
    let key = |id: &str| {
        format!(
            "[[secrets]]\nid = \"{id}\"\ntitle = \"{id}\"\nendpoint = \"m\"\nheader = \"X-{id}\"\n"
        )
    };
    PAGE.to_owned() + &key("a") + &key("b")
}

/// A copy of the program with its folders in `home`, on the computer whose store is `store`.
fn copy(home: &Path, of: Copy, store: &Pretend) -> Plugins {
    let dirs = Dirs {
        registry: home.join("config").join("plugins.json"),
        data: home.join("data"),
    };
    let vault = Vault::new(of, home.join("config"));
    let vault = vault.with(Box::new(store.clone())).cheap();
    let p = Plugins::new(dirs, Host::new("0.3.8"), Ok(()), vault, no_shelf(home));
    p.load(true);
    p
}

fn state(p: &Plugins, secret: &str) -> KeyState {
    p.key_state(&p.get(ID).unwrap(), secret)
}

fn key(p: &Plugins, secret: &str) -> Option<String> {
    p.key(&p.get(ID).unwrap(), secret).unwrap()
}

/// What a key is kept as now.
fn name(p: &Plugins, secret: &str) -> String {
    let p = p.get(ID).unwrap();
    vault::name_of(ID, secret, &p.record.secrets[secret])
}

fn install(b: &Bench, p: &Plugins) {
    let look = p.inspect_path(&b.folder(&page_files(&manifest()))).unwrap();
    p.install(&look.id, &yes(&["net"])).unwrap();
    p.set_secret(ID, "a", Some("sk-a")).unwrap();
    p.set_secret(ID, "b", Some("sk-b")).unwrap();
}

/// Every file in a folder that has this in it. A move is over when the call returns, no thread goes on
/// with it, so what is there now counts, also when it is gone a moment later. That a file is listed and
/// can't be read is no trace of ours: on Windows a virus scanner's driver makes an empty one for less
/// than a millisecond where one was just written (seen as `PLUGIN-SECRETS.JSON.tmp`, always of 0 bytes,
/// where the program writes the name in small letters). So the folder is looked at until the names are
/// the same before and after all of them were read.
fn holds(dir: &Path, what: &str) -> Vec<PathBuf> {
    fn names(dir: &Path, out: &mut BTreeSet<PathBuf>) {
        for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            match e.file_type() {
                Ok(t) if t.is_dir() => names(&e.path(), out),
                _ => drop(out.insert(e.path())),
            }
        }
    }
    let list = || {
        let mut out = BTreeSet::new();
        names(dir, &mut out);
        out
    };
    let mut found = BTreeSet::new();
    let mut last = String::new();
    for _ in 0..100 {
        let all = list();
        let mut whole = true;
        for p in &all {
            match std::fs::read(p) {
                Ok(bytes) if bytes.windows(what.len()).any(|w| w == what.as_bytes()) => {
                    found.insert(p.clone());
                }
                Ok(_) => {}
                Err(e) => (whole, last) = (false, format!("{}: {e}", p.display())),
            }
        }
        if whole && list() == all {
            let left = all
                .iter()
                .find(|p| p.extension().is_some_and(|e| e == "tmp"));
            assert_eq!(left, None, "a file that wasn't finished is left");
            return found.into_iter().collect();
        }
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    panic!("the files keep coming and going, the last one: {last}");
}

/// What would be taken away only after the call returned is seen all the same.
#[test]
fn a_trace_that_goes_a_moment_later_is_one() {
    let dir = tempfile::tempdir().unwrap();
    let late = dir.path().join("late.json");
    std::fs::write(&late, "sk-a").unwrap();
    std::thread::scope(|s| {
        s.spawn(|| {
            std::thread::sleep(std::time::Duration::from_millis(20));
            std::fs::remove_file(&late).unwrap();
        });
        assert_eq!(holds(dir.path(), "sk-a"), std::slice::from_ref(&late));
    });
    assert!(holds(dir.path(), "sk-a").is_empty());
}

/// From every place to every other: moved, and in that one only.
#[test]
fn moving_leaves_nothing_behind() {
    let b = bench();
    let store = Pretend::default();
    let home = b.tmp.path().join("portable");
    let p = copy(&home, Copy::Portable, &store);
    install(&b, &p);
    assert_eq!(p.key_places().place, Kept::System);
    for from in Kept::ALL {
        for to in Kept::ALL {
            p.keep_keys(from, "passphrase").unwrap();
            p.keep_keys(to, "passphrase").unwrap();
            assert_eq!(
                (key(&p, "a").as_deref(), key(&p, "b").as_deref()),
                (Some("sk-a"), Some("sk-b")),
                "{from:?} → {to:?}"
            );
            assert_eq!(state(&p, "a"), KeyState::Ready);
            let there: Vec<Kept> = Kept::ALL
                .into_iter()
                .filter(|k| p.vault.has(*k, &name(&p, "a")))
                .collect();
            assert_eq!(there, [to]);
            assert_eq!(p.key_places().place, to);
            assert_eq!(store.keys.lock().is_empty(), to != Kept::System);
            assert_eq!(holds(&home, "sk-a").is_empty(), to != Kept::File);
            assert_eq!(p.key_places().sealed, to == Kept::Sealed);
        }
    }
}

/// It can't be put where the user wants it: all stays as it was, and is still in one place.
#[test]
fn a_move_that_fails() {
    let b = bench();
    let store = Pretend::default();
    let home = b.tmp.path().join("portable");
    let p = copy(&home, Copy::Portable, &store);
    install(&b, &p);
    p.keep_keys(Kept::File, "").unwrap();
    *store.refuses.lock() = Some("full".into());
    let e = p.keep_keys(Kept::System, "").unwrap_err();
    assert!(
        e.code == "io" && e.message.contains("full"),
        "{}",
        e.message
    );
    assert_eq!(key(&p, "a").as_deref(), Some("sk-a"));
    assert_eq!(p.key_places().place, Kept::File);
    assert!(store.keys.lock().is_empty());
    // the record can't be written
    *store.refuses.lock() = None;
    let blocked = p.dirs.registry.with_file_name("plugins.json.tmp");
    std::fs::create_dir(&blocked).unwrap();
    for to in [Kept::System, Kept::Sealed, Kept::Memory] {
        p.keep_keys(to, "passphrase").unwrap_err();
        assert_eq!(key(&p, "b").as_deref(), Some("sk-b"));
        assert!(!p.vault.has(to, "lenny.page/a") && !p.key_places().sealed);
    }
    std::fs::remove_dir(&blocked).unwrap();
    // no real passphrase, and a place there isn't
    for short in ["", "12345"] {
        assert_eq!(
            p.keep_keys(Kept::Sealed, short).unwrap_err().code,
            "refused"
        );
    }
    let installed = copy(&b.tmp.path().join("installed"), Copy::Installed, &store);
    assert_eq!(
        installed.keep_keys(Kept::File, "").unwrap_err().code,
        "refused"
    );
}

/// What was typed and isn't there any more is not said to be there.
#[test]
fn gone_is_not_there() {
    let b = bench();
    let store = Pretend::default();
    let home = b.tmp.path().join("portable");
    let p = copy(&home, Copy::Portable, &store);
    install(&b, &p);
    // the folder on another computer, and back
    let away = b.tmp.path().join("away");
    std::fs::rename(&home, &away).unwrap();
    let other = copy(&away, Copy::Portable, &Pretend::default());
    assert_eq!(state(&other, "a"), KeyState::Gone);
    assert_eq!(key(&other, "a"), None);
    let back = copy(&away, Copy::Portable, &store);
    assert_eq!(state(&back, "a"), KeyState::Ready);
    // deleted in the system's own window
    let name = store.all().unwrap().into_iter();
    let name = { name }.find(|n| n.contains("/a#"));
    store.delete(&name.unwrap()).unwrap();
    assert_eq!(
        (state(&back, "a"), state(&back, "b")),
        (KeyState::Gone, KeyState::Ready)
    );
    // only for the run: gone with it, and typed again it is there
    back.keep_keys(Kept::Memory, "").unwrap();
    let next = copy(&away, Copy::Portable, &store);
    assert_eq!(state(&next, "b"), KeyState::Gone);
    next.set_secret(ID, "b", Some("sk-new")).unwrap();
    assert_eq!(
        (state(&next, "b"), key(&next, "b").as_deref()),
        (KeyState::Ready, Some("sk-new"))
    );
    // moving takes along what there is
    next.keep_keys(Kept::File, "").unwrap();
    assert_eq!(
        (state(&next, "a"), state(&next, "b")),
        (KeyState::Gone, KeyState::Ready)
    );
}

/// The passphrase is asked for once in a run; without it the key can't be had, and is known to be
/// there.
#[test]
fn a_passphrase() {
    let b = bench();
    let store = Pretend::default();
    let home = b.tmp.path().join("portable");
    let p = copy(&home, Copy::Portable, &store);
    install(&b, &p);
    p.keep_keys(Kept::Sealed, "sésame 开门").unwrap();
    assert!(holds(&home, "sésame").is_empty() && holds(&home, "sk-a").is_empty());
    // on another computer as well
    let next = copy(&home, Copy::Portable, &Pretend::default());
    let places = next.key_places();
    assert!(places.sealed && places.locked && places.place == Kept::Sealed);
    assert_eq!(state(&next, "a"), KeyState::Ready);
    let plugin = next.get(ID).unwrap();
    assert!(matches!(next.key(&plugin, "a"), Err(vault::Fail::Locked)));
    assert_eq!(
        next.set_secret(ID, "a", Some("x")).unwrap_err().code,
        "locked"
    );
    assert_eq!(next.keep_keys(Kept::File, "").unwrap_err().code, "locked");
    assert_eq!(
        next.unlock_keys("sesame 开门").unwrap_err().code,
        "passphrase"
    );
    next.unlock_keys("sésame 开门").unwrap();
    assert_eq!(key(&next, "a").as_deref(), Some("sk-a"));
    // forgotten: started over, the keys have to be typed again
    let next = copy(&home, Copy::Portable, &store);
    next.drop_sealed_keys().unwrap();
    assert_eq!(state(&next, "a"), KeyState::Gone);
    next.keep_keys(Kept::Sealed, "another one").unwrap();
    next.set_secret(ID, "a", Some("sk-2")).unwrap();
    assert_eq!(key(&next, "a").as_deref(), Some("sk-2"));
}

/// Uninstalled: gone wherever it was. And all at once, also of copies that aren't there any more.
#[test]
fn nothing_is_left() {
    let b = bench();
    let store = Pretend::default();
    let (one, two) = (b.tmp.path().join("one"), b.tmp.path().join("two"));
    let p = copy(&one, Copy::Portable, &store);
    install(&b, &p);
    for place in Kept::ALL {
        p.vault.seal("passphrase").ok();
        p.vault.set(place, &name(&p, "a"), "sk-a").unwrap();
    }
    p.uninstall(ID, false).unwrap();
    assert!(store.keys.lock().is_empty() && holds(&one, "sk-").is_empty());
    assert!(p.vault.sealed_names().is_empty());

    install(&b, &p);
    let q = copy(&two, Copy::Portable, &store);
    install(&b, &q);
    std::fs::remove_dir_all(&one).unwrap();
    assert_eq!(store.keys.lock().len(), 4);
    assert_eq!(q.forget_all_keys().unwrap(), 4);
    assert!(store.keys.lock().is_empty());
    assert_eq!(state(&q, "a"), KeyState::None);
}

/// The whole folder copied: both copies have the same names in the user's credential store. What is
/// typed in one for another address is not found by the other, and can't go to its address.
#[test]
fn a_copy_of_the_folder() {
    let b = bench();
    let store = Pretend::default();
    let (one, two) = (b.tmp.path().join("one"), b.tmp.path().join("two"));
    let text = PAGE.to_owned()
        + "[[endpoints]]\nid = \"own\"\ntitle = \"自己的\"\n\
           [[secrets]]\nid = \"a\"\ntitle = \"a\"\nendpoint = \"own\"\nheader = \"X-A\"\n";
    let p = copy(&one, Copy::Portable, &store);
    let look = p.inspect_path(&b.folder(&page_files(&text))).unwrap();
    p.install(&look.id, &yes(&["net"])).unwrap();
    let to = |p: &Plugins, url: &str| {
        let at = Address::parse(url).unwrap();
        p.set_endpoint(ID, "own", Some((&at, Reach::Public)))
            .unwrap();
    };
    to(&p, "https://one.test/v1");
    p.set_secret(ID, "a", Some("sk-one")).unwrap();
    // copied, notes and all
    for part in ["config", "data"] {
        copy_folder(&one.join(part), &two.join(part));
    }
    let q = copy(&two, Copy::Portable, &store);
    assert_eq!(key(&q, "a").as_deref(), Some("sk-one")); // the same key for the same address
    to(&q, "https://two.test/v1");
    assert_eq!(state(&q, "a"), KeyState::OtherAddress);
    q.set_secret(ID, "a", Some("sk-two")).unwrap();
    assert_eq!(key(&q, "a").as_deref(), Some("sk-two"));
    // the first copy has its own, or none: never the other's
    p.load(true);
    assert!([None, Some("sk-one")].contains(&key(&p, "a").as_deref()));
    p.set_secret(ID, "a", Some("sk-one")).unwrap();
    q.uninstall(ID, false).unwrap();
    assert_eq!(key(&p, "a").as_deref(), Some("sk-one"));

    // the user says that a key may go to the new address: it is kept for that one from then on
    let old = name(&p, "a");
    to(&p, "https://three.test/v1");
    assert_eq!(state(&p, "a"), KeyState::OtherAddress);
    p.confirm_secret(ID, "a").unwrap();
    assert_eq!(
        (state(&p, "a"), key(&p, "a").as_deref()),
        (KeyState::Ready, Some("sk-one"))
    );
    assert!(!p.vault.has(Kept::System, &old));
    assert_eq!(store.keys.lock().len(), 1);
}

fn copy_folder(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for e in std::fs::read_dir(from).into_iter().flatten().flatten() {
        let at = to.join(e.file_name());
        match e.path().is_dir() {
            true => copy_folder(&e.path(), &at),
            false => drop(std::fs::copy(e.path(), at).unwrap()),
        }
    }
}

/// A power cut when the record says "encrypted" and the plain file is still there: the next start
/// clears it. What has a record stays.
#[test]
fn a_power_cut_while_moving() {
    let b = bench();
    let home = b.tmp.path().join("copy");
    let store = Pretend::default();
    let p = copy(&home, Copy::Portable, &store);
    install(&b, &p);
    p.keep_keys(Kept::File, "").unwrap();
    p.set_secret(ID, "a", Some("sk-plain-1")).unwrap();
    let plain = holds(&home, "sk-plain-1");
    assert_eq!(plain.len(), 1, "{plain:?}");
    let before = std::fs::read(&plain[0]).unwrap();
    p.keep_keys(Kept::Sealed, "offen sesam").unwrap();
    assert!(holds(&home, "sk-plain-1").is_empty());
    std::fs::write(&plain[0], &before).unwrap();
    std::fs::write(plain[0].with_extension("json.tmp"), &before).unwrap();

    let again = copy(&home, Copy::Portable, &store);
    again.load(true);
    assert!(holds(&home, "sk-plain-1").is_empty());
    again.unlock_keys("offen sesam").unwrap();
    assert_eq!(key(&again, "a").as_deref(), Some("sk-plain-1"));
    // and once more: nothing that is meant to be there goes
    let again = copy(&home, Copy::Portable, &store);
    again.load(true);
    again.unlock_keys("offen sesam").unwrap();
    assert_eq!(key(&again, "a").as_deref(), Some("sk-plain-1"));
}

/// A plain file that can't be read is not an empty one.
#[test]
fn a_broken_file_is_left_alone() {
    let b = bench();
    let home = b.tmp.path().join("copy");
    let p = copy(&home, Copy::Portable, &Pretend::default());
    install(&b, &p);
    p.keep_keys(Kept::File, "").unwrap();
    p.set_secret(ID, "a", Some("sk-plain-1")).unwrap();
    let file = holds(&home, "sk-plain-1").remove(0);
    let mut text = std::fs::read_to_string(&file).unwrap();
    text.pop();
    std::fs::write(&file, &text).unwrap();
    let e = p.set_secret(ID, "a", Some("sk-plain-2")).unwrap_err();
    assert!(e.message.contains("plugin-secrets.json"), "{}", e.message);
    assert_eq!(std::fs::read_to_string(&file).unwrap(), text);
    // and the record says what it said
    assert_eq!(p.get(ID).unwrap().record.secrets["a"].kept, "file");
}

/// What the credential store doesn't give up is said; the plugin is gone all the same.
#[test]
fn not_deleted_is_said() {
    let b = bench();
    let store = Pretend::default();
    let p = copy(&b.tmp.path().join("copy"), Copy::Installed, &store);
    install(&b, &p);
    p.set_secret(ID, "a", Some("sk-1")).unwrap();
    *store.keeps.lock() = true;
    let e = p.set_secret(ID, "a", None).unwrap_err();
    assert_eq!(e.code, "left");
    *store.keeps.lock() = false;
    p.set_secret(ID, "a", Some("sk-2")).unwrap();
    *store.keeps.lock() = true;
    assert_eq!(p.uninstall(ID, false).unwrap_err().code, "left");
    assert!(p.get(ID).is_none());
}

/// Two windows of one copy: the other one started over with another passphrase. What this one saves
/// with the old key nobody could ever read again.
#[test]
fn a_passphrase_from_before() {
    let b = bench();
    let home = b.tmp.path().join("copy");
    let store = Pretend::default();
    let one = copy(&home, Copy::Portable, &store);
    install(&b, &one);
    one.keep_keys(Kept::Sealed, "offen sesam").unwrap();
    one.set_secret(ID, "a", Some("sk-1")).unwrap();
    let two = copy(&home, Copy::Portable, &store);
    two.load(true);
    two.drop_sealed_keys().unwrap();
    two.keep_keys(Kept::Sealed, "another one").unwrap();
    let e = one.set_secret(ID, "a", Some("sk-2")).unwrap_err();
    assert_eq!(e.code, "locked");
    one.unlock_keys("another one").unwrap();
    one.set_secret(ID, "a", Some("sk-2")).unwrap();
    two.load(true);
    assert_eq!(key(&two, "a").as_deref(), Some("sk-2"));
}
