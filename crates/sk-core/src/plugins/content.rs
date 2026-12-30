//! What an extension pack brings: cleanup rules, export templates, class colours (docs/plugins.md,
//! section 3). None of it runs; what has to be kept out is what misleads, so everything is checked
//! more strictly than the user's own files of the same kind.

use serde::Deserialize;

use super::manifest::Manifest;
use super::package::Files;
use crate::classes::Paint;
use crate::export::{self, PackTemplate};
use crate::i18n::t;
use crate::insights::{self, Rule};
use crate::tr;

/// A colour's least contrast with the treemap's folder frames, in both themes: what the faintest
/// built-in class has.
const MIN_CONTRAST: f64 = 1.5;
/// The folder frames nearest to and furthest from the treemap's ground
/// (design/tokens/treemap.tokens.json, themes/light.tokens.json).
const DARK: [&str; 2] = ["#0C0E12", "#171A20"];
const LIGHT: [&str; 2] = ["#F3F5F9", "#E4E6EA"];
/// Longest files read: what a small archive unfolds to is many times that once parsed.
const MAX_RULES_BYTES: usize = 1 << 20;
const MAX_ALL_RULES_BYTES: usize = 4 << 20;
const MAX_COLORS_BYTES: usize = 16 << 10;

#[derive(Clone, Debug, Default)]
pub struct Content {
    pub rules: Vec<Rule>,
    pub templates: Vec<PackTemplate>,
    pub paint: Paint,
}

impl Content {
    pub fn is_empty(&self) -> bool {
        self.rules.is_empty() && self.templates.is_empty() && self.paint.is_empty()
    }

    /// The content a manifest names, and what is wrong with it (one line each). What is right is
    /// there in any case.
    pub fn read(m: &Manifest, files: &Files) -> (Content, Vec<String>) {
        let mut out = Content::default();
        let mut problems = Vec::new();
        let text_of = |path: &str, problems: &mut Vec<String>| {
            let found = files.text(path).map(str::to_owned);
            if found.is_none() {
                problems.push(tr!("{path} 不是 UTF-8 编码的文本", path = path));
            }
            found
        };
        let icon = m.page.as_ref().map_or("", |p| &p.icon);
        if let Some(Err(why)) = files.get(icon).map(|b| super::icon::check(icon, b)) {
            problems.push(why);
        }
        let mut read = 0;
        for path in &m.contents.insights {
            let len = files.get(path).map_or(0, |b| b.len());
            read += len;
            if len > MAX_RULES_BYTES || read > MAX_ALL_RULES_BYTES {
                problems.push(tr!("{path} 太大", path = path));
                break;
            }
            let Some(text) = text_of(path, &mut problems) else {
                continue;
            };
            let (rules, wrong) = insights::parse_pack(&m.id, &text, path);
            problems.extend(wrong.into_iter().map(|p| p.message));
            for r in rules {
                if out.rules.iter().any(|o| o.id == r.id) {
                    problems.push(tr!(
                        "规则 {rule} 在两个文件里都有",
                        rule = r.id.split(':').next_back().unwrap_or("")
                    ));
                } else {
                    out.rules.push(r);
                }
            }
        }
        if let Some(why) = insights::pack_too_many(&out.rules) {
            problems.push(why);
            out.rules.clear();
        }
        for path in &m.contents.export_templates {
            let Some(source) = text_of(path, &mut problems) else {
                continue;
            };
            let file = path.rsplit('/').next().unwrap_or(path);
            let title = file.rsplit_once('.').map_or(file, |(s, _)| s).to_owned();
            if source.len() as u64 > export::MAX_TEMPLATE_BYTES {
                problems.push(tr!("{path} 太大", path = path));
                continue;
            }
            let template = export::parse_template(&source, &title);
            if let Some(i) = template
                .issues
                .iter()
                .find(|i| i.severity == export::Severity::Error)
            {
                problems.push(tr!(
                    "{path} 第 {line} 行：{error}",
                    path = path,
                    line = i.line,
                    error = i.message.as_str()
                ));
                continue;
            }
            let suggested = template.file_name.trim();
            if !suggested.is_empty() && !export::pack_may_write(suggested) {
                problems.push(tr!(
                    "{path} 建议的文件名 {name} 不行：只能是 {endings}",
                    path = path,
                    name = template.file_name.as_str(),
                    endings = export::PACK_ENDINGS.join(t("、"))
                ));
                continue;
            }
            out.templates.push(PackTemplate {
                name: format!("{}{}/{file}", export::PACK_PREFIX, m.id),
                title,
                pack: m.name.clone(),
                source,
            });
        }
        let mut names: Vec<&str> = out.templates.iter().map(|t| t.name.as_str()).collect();
        names.sort_unstable();
        if names.windows(2).any(|w| w[0] == w[1]) {
            problems.push(tr!("两个导出模板同名"));
        }
        let colors_len = files.get(&m.contents.class_colors).map_or(0, |b| b.len());
        if colors_len > MAX_COLORS_BYTES {
            problems.push(tr!("{path} 太大", path = m.contents.class_colors.as_str()));
        } else if !m.contents.class_colors.is_empty()
            && let Some(text) = text_of(&m.contents.class_colors, &mut problems)
        {
            match colors(&text) {
                Ok(p) => out.paint = p,
                Err(e) => problems.push(tr!(
                    "{path}：{error}",
                    path = m.contents.class_colors.as_str(),
                    error = e
                )),
            }
        }
        (out, problems)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Colors {
    dark: String,
    light: String,
}

/// `[video] dark = "#E07A1F" light = "#C46410"`: a colour for each theme, for built-in classes.
fn colors(text: &str) -> Result<Paint, String> {
    let table: std::collections::BTreeMap<String, Colors> =
        toml::from_str(text).map_err(|e| e.to_string().trim().replace('\n', " "))?;
    let mut out = Paint::new();
    for (id, c) in table {
        let known = sk_protocol::classes::builtin_classes()
            .iter()
            .any(|b| b.id == id);
        if !known || id == sk_protocol::classes::OTHER {
            return Err(tr!("没有 {id} 这个类别，或者它的颜色不能改", id = id));
        }
        for (color, grounds) in [(&c.dark, DARK), (&c.light, LIGHT)] {
            let Some(l) = luminance(color) else {
                return Err(tr!(
                    "{id} 的颜色 {color} 要写成 #RRGGBB",
                    id = id,
                    color = color.as_str()
                ));
            };
            let least = grounds
                .iter()
                .filter_map(|g| luminance(g))
                .map(|g| (l.max(g) + 0.05) / (l.min(g) + 0.05))
                .fold(f64::MAX, f64::min);
            if least < MIN_CONTRAST {
                return Err(tr!(
                    "{id} 的颜色 {color} 和底色分不开：对比度 {n}，至少要 {min}",
                    id = id,
                    color = color.as_str(),
                    n = format!("{least:.2}"),
                    min = MIN_CONTRAST.to_string()
                ));
            }
        }
        out.insert(id, (c.dark.to_uppercase(), c.light.to_uppercase()));
    }
    Ok(out)
}

/// WCAG relative luminance of `#RRGGBB`.
fn luminance(color: &str) -> Option<f64> {
    let hex = color.strip_prefix('#')?;
    if hex.len() != 6 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let part = |i: usize| {
        let c = f64::from(u8::from_str_radix(&hex[i..i + 2], 16).unwrap_or(0)) / 255.0;
        if c <= 0.039_28 {
            c / 12.92
        } else {
            ((c + 0.055) / 1.055).powf(2.4)
        }
    };
    Some(0.2126 * part(0) + 0.7152 * part(2) + 0.0722 * part(4))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colours_need_both_themes_a_known_class_and_contrast() {
        let ok = colors("[video]\ndark = \"#e07a1f\"\nlight = \"#c46410\"").unwrap();
        assert_eq!(ok["video"], ("#E07A1F".into(), "#C46410".into()));
        for bad in [
            "[video]\ndark = \"#e07a1f\"",
            "[video]\ndark = \"#e07a1f\"\nlight = \"#c46410\"\nmore = 1",
            "[nothing]\ndark = \"#e07a1f\"\nlight = \"#c46410\"",
            "[other]\ndark = \"#e07a1f\"\nlight = \"#c46410\"",
            "[video]\ndark = \"orange\"\nlight = \"#c46410\"",
            "[video]\ndark = \"#101010\"\nlight = \"#c46410\"",
            "[video]\ndark = \"#e07a1f\"\nlight = \"#f0f0f0\"",
        ] {
            assert!(colors(bad).is_err(), "{bad}");
        }
    }

    /// The bar is where the built-in palette is: none of its own colours falls below it.
    #[test]
    fn the_built_in_colours_pass() {
        let read = |f: &str| -> serde_json::Value {
            let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../../design/tokens/");
            serde_json::from_str(&std::fs::read_to_string(format!("{root}{f}")).unwrap()).unwrap()
        };
        let (dark, light) = (
            read("treemap.tokens.json"),
            read("themes/light.tokens.json"),
        );
        let color = |v: &serde_json::Value, id: &str| {
            v["treemap"]["class"][id]["$value"]
                .as_str()
                .unwrap()
                .to_owned()
        };
        for c in sk_protocol::classes::builtin_classes() {
            if c.id != sk_protocol::classes::OTHER {
                let (d, l) = (color(&dark, &c.id), color(&light, &c.id));
                colors(&format!("[{}]\ndark = \"{d}\"\nlight = \"{l}\"", c.id)).unwrap();
            }
        }
        let frame = |v: &serde_json::Value, n: &str| {
            v["treemap"]["level"][n]["bg"]["$value"]
                .as_str()
                .unwrap()
                .to_owned()
        };
        assert_eq!([frame(&dark, "0"), frame(&dark, "3")], DARK);
        assert_eq!([frame(&light, "0"), frame(&light, "3")], LIGHT);
    }
}
