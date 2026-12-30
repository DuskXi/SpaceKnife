//! The official plugins that there were when this program was built (build.rs): what the plugins page
//! shows of them before SpaceKnife's catalog was fetched, or where it can't be checked. Only words:
//! nothing is installed from here.

use std::collections::BTreeMap;
use std::sync::LazyLock;

use serde::Deserialize;

use super::manifest::{OFFICIAL_PREFIX, Permission, Text, id_ok};

#[derive(Clone, Debug, PartialEq)]
pub struct Known {
    pub id: String,
    pub name: Text,
    pub description: Text,
    pub icon: Option<&'static str>,
    /// it has a page of its own; else it is an extension pack
    pub code: bool,
    pub permissions: Vec<Permission>,
}

static FILES: &[(&str, Option<&str>)] = include!(concat!(env!("OUT_DIR"), "/official_plugins.rs"));

/// In the order of their ids.
pub fn known() -> &'static [Known] {
    static ALL: LazyLock<Vec<Known>> = LazyLock::new(|| {
        let all = FILES.iter();
        all.filter_map(|(manifest, icon)| read(manifest, *icon))
            .collect()
    });
    &ALL
}

/// (What it says of itself, no more: whether all of it is good is seen when it is installed.)
fn read(manifest: &str, icon: Option<&'static str>) -> Option<Known> {
    #[derive(Default, Deserialize)]
    #[serde(default)]
    struct Words {
        name: Option<String>,
        description: Option<String>,
    }
    #[derive(Deserialize)]
    struct Asked {
        #[serde(rename = "use")]
        name: String,
    }
    #[derive(Deserialize)]
    struct Raw {
        id: String,
        name: String,
        #[serde(default)]
        description: String,
        #[serde(default)]
        i18n: BTreeMap<String, Words>,
        #[serde(default)]
        page: Option<toml::Value>,
        #[serde(default)]
        permissions: Vec<Asked>,
    }
    let raw: Raw = toml::from_str(manifest).ok()?;
    if !id_ok(&raw.id) || !raw.id.starts_with(OFFICIAL_PREFIX) {
        return None;
    }
    let words = |own: String, of: fn(&Words) -> &Option<String>| Text {
        own,
        i18n: raw
            .i18n
            .iter()
            .filter_map(|(lang, w)| Some((crate::i18n::tag(lang), of(w).clone()?)))
            .collect(),
    };
    Some(Known {
        name: words(raw.name.clone(), |w| &w.name),
        description: words(raw.description.clone(), |w| &w.description),
        icon,
        code: raw.page.is_some(),
        permissions: raw
            .permissions
            .iter()
            .filter_map(|p| Permission::parse(&p.name))
            .collect(),
        id: raw.id,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_a_manifest_says() {
        let k = read(
            "manifest = 1\nid = \"spaceknife.a\"\nversion = \"9.0.0\"\nname = \"甲\"\ndescription = \"乙\"\ni18n.en.name = \"A\"\n\
             [requires]\napi = 99\n[page]\nentry = \"x\"\nsomething = \"new\"\n[[permissions]]\nuse = \"scan.read\"\nwhy = \"\"\n[[permissions]]\nuse = \"none.such\"\nwhy = \"\"\n",
            None,
        )
        .unwrap();
        assert_eq!((k.name.get("en"), k.name.get("zh-CN")), ("A", "甲"));
        assert_eq!((k.description.get("en"), k.code), ("乙", true));
        assert_eq!(k.permissions, [Permission::ScanRead]);
        assert_eq!(read("id = \"lenny.a\"\nname = \"a\"\n", None), None);
        // those of this repository are all good
        assert_eq!(known().len(), FILES.len());
    }
}
