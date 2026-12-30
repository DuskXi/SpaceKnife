//! What the user has set about the look, for the plugins' style sheet (docs/plugins.md, section 5.10):
//! the accent, the colours of the file classes, less motion. The theme is in the context. It is no
//! event and nothing a plugin asks for: `v1.js` puts it below what the page says itself (`wear`), at
//! once when it changes.

use std::sync::Arc;

use serde_json::{Map, Value, json};
use sk_core::settings::{ACCENTS, CLASS_COLORS, SINGLE, TEAL};

use crate::app::Server;

/// The accents of the settings by their names in `v1.css` (design/tokens, `color.accent`), in the
/// order of [`ACCENTS`]; the first is the one it has anyway.
const SLOTS: [&str; 4] = ["", "lime", "teal", "orange"];
/// The classes that have a colour in `v1.css`. Those the user made have none there.
const CLASSES: [&str; 10] = [
    "video", "image", "audio", "archive", "exec", "doc", "game", "code", "data", "other",
];
/// The classes that have another colour where a class has one hue (`appearance.class_colors`), in
/// the light and in the dark theme (design/tokens, `treemap.classOne.file`), and those that have
/// where the programs are teal on top of that (`treemap.classTeal.file`).
const ONES: [(&str, &str, &str); 2] = [
    ("game", "#BE1022", "#993A33"),
    ("doc", "#505DC6", "#535EB8"),
];
const TEALS: [(&str, &str, &str); 2] = [
    ("exec", "#06AD9E", "#06AD9E"),
    ("data", "#65D18E", "#8BE6AA"),
];
/// The text on an accent: as the interface chooses it (`inkOnAccent`, apps/desktop/app/lib/theme.ts).
const INKS: [&str; 2] = ["#FFFFFF", "#0B0C10"];

/// `{ "look": { "accent", "light", "dark", "calm" } }`: `light` and `dark` are variables of `v1.css`
/// without their `--sk-`, only those that differ from it.
pub fn message(server: &Arc<Server>) -> Value {
    let settings = &server.settings;
    let table = sk_core::classes::active();
    let scheme = settings.get_str(CLASS_COLORS);
    let of = |id: &str| {
        table
            .by_id(id)
            .map(|c| in_scheme(&scheme, id, (&c.color_light, &c.color)))
    };
    let calm = settings.get_str("appearance.reduce_motion") == "on";
    look(&settings.get_str("appearance.accent"), of, calm)
}

/// A class's colours in the light and in the dark theme: what the user picked, else the scheme's
/// where it has another than `v1.css`.
fn in_scheme<'a>(scheme: &str, id: &str, user: (&'a str, &'a str)) -> (&'a str, &'a str) {
    let others = match scheme {
        SINGLE => [&ONES[..], &[]],
        TEAL => [&ONES[..], &TEALS[..]],
        _ => [&[][..], &[]],
    };
    let (_, light, dark) = *others
        .iter()
        .flat_map(|of| of.iter())
        .find(|(t, ..)| *t == id)
        .unwrap_or(&("", "", ""));
    let or = |own: &'a str, scheme: &'static str| if own.is_empty() { scheme } else { own };
    (or(user.0, light), or(user.1, dark))
}

fn look<'a>(accent: &str, class: impl Fn(&str) -> Option<(&'a str, &'a str)>, calm: bool) -> Value {
    let accent = accent.to_ascii_uppercase();
    let slot = ACCENTS.iter().position(|a| *a == accent);
    let mut themes = [Map::new(), Map::new()];
    if slot.is_none() && is_colour(&accent) {
        for t in &mut themes {
            t.insert("accent".into(), json!(accent));
            t.insert("on-accent".into(), json!(ink_on(&accent)));
        }
    }
    for id in CLASSES {
        let Some((light, dark)) = class(id) else {
            continue;
        };
        for (t, colour) in themes.iter_mut().zip([light, dark]) {
            if is_colour(colour) {
                t.insert(format!("class-{id}"), json!(colour));
            }
        }
    }
    let [light, dark] = themes;
    json!({ "look": { "accent": slot.map_or("", |n| SLOTS[n]), "light": light, "dark": dark, "calm": calm } })
}

/// `#RRGGBB` and nothing else: it goes into a style sheet.
fn is_colour(text: &str) -> bool {
    text.len() == 7 && text.starts_with('#') && text[1..].bytes().all(|b| b.is_ascii_hexdigit())
}

fn ink_on(hex: &str) -> &'static str {
    let [white, dark] = INKS.map(|ink| {
        let (a, b) = (luminance(hex), luminance(ink));
        (a.max(b) + 0.05) / (a.min(b) + 0.05)
    });
    INKS[usize::from(white < dark)]
}

fn luminance(hex: &str) -> f64 {
    let part = |at: usize| {
        let c = f64::from(u8::from_str_radix(&hex[at..at + 2], 16).unwrap_or(0)) / 255.0;
        if c <= 0.04045 {
            c / 12.92
        } else {
            ((c + 0.055) / 1.055).powf(2.4)
        }
    };
    0.2126 * part(1) + 0.7152 * part(3) + 0.0722 * part(5)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_differs_from_the_style_sheet_and_nothing_else() {
        let none = |_: &str| Some(("", ""));
        let plain = json!({"look": {"accent": "", "light": {}, "dark": {}, "calm": false}});
        assert_eq!(look(ACCENTS[0], none, false), plain);
        assert_eq!(look("nonsense", none, false), plain);
        assert_eq!(look("#5ec8b8", none, true)["look"]["accent"], "teal");
        // one of the user's own is the same in both themes, with a text that can be read on it
        let own = &look("#ffee00", none, false)["look"];
        assert_eq!(
            own["light"],
            json!({"accent": "#FFEE00", "on-accent": "#0B0C10"})
        );
        assert_eq!(own["dark"], own["light"]);
        assert_eq!(
            look("#102030", none, false)["look"]["dark"]["on-accent"],
            "#FFFFFF"
        );
        // a class can have a colour in one theme only; what is no colour never gets into the page
        let class = |id: &str| match id {
            "video" => Some(("#112233", "")),
            "code" => Some(("red;} body{display:none", "#445566")),
            _ => None,
        };
        let some = &look(ACCENTS[0], class, false)["look"];
        assert_eq!(some["light"], json!({"class-video": "#112233"}));
        assert_eq!(some["dark"], json!({"class-code": "#445566"}));
    }

    #[test]
    fn a_schemes_colours_reach_the_page_and_are_the_tokens() {
        for id in CLASSES {
            assert_eq!(in_scheme("several", id, ("", "")), ("", ""));
        }
        // what the user picked stays, in the theme it was picked for
        assert_eq!(
            in_scheme(TEAL, "exec", ("", "#112233")),
            ("#06AD9E", "#112233")
        );
        let read = |file: &str| -> Value {
            let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../design/tokens/");
            serde_json::from_str(&std::fs::read_to_string(format!("{path}{file}")).unwrap())
                .unwrap()
        };
        for (scheme, groups) in [
            (SINGLE, &["classOne"][..]),
            (TEAL, &["classOne", "classTeal"]),
        ] {
            let all = &look(
                ACCENTS[0],
                |id| Some(in_scheme(scheme, id, ("", ""))),
                false,
            )["look"];
            for (theme, file) in [
                ("light", "themes/light.tokens.json"),
                ("dark", "treemap.tokens.json"),
            ] {
                let tokens = &read(file)["treemap"];
                let mut want = Map::new();
                for group in groups {
                    let of = tokens[group]["file"].as_object().unwrap();
                    for (id, t) in of.iter().filter(|(id, _)| !id.starts_with('$')) {
                        want.insert(format!("class-{id}"), t["$value"].clone());
                    }
                }
                assert_eq!(all[theme], Value::Object(want), "{scheme} {theme}");
            }
        }
    }

    #[test]
    fn the_accents_are_in_the_style_sheet_by_these_names() {
        let css = sk_core::plugins::page::V1_CSS;
        for (slot, dark) in SLOTS.iter().zip(ACCENTS).skip(1) {
            let line = format!(
                r#":where([data-theme="dark"][data-accent="{slot}"]) {{ --sk-accent: {dark}; }}"#
            );
            assert!(css.contains(&line), "{line}");
        }
        for id in CLASSES {
            assert!(css.contains(&format!("--sk-class-{id}:")), "{id}");
        }
    }
}
