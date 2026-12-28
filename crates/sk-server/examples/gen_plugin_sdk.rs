//! What `packages/plugin-sdk` has from the program itself: the types of the tools, the schema of
//! `plugin.toml`, and the program's own `v1.js` and `v1.css` for the preview.
//!
//! ```text
//! cargo run -p sk-server --example gen_plugin_sdk              # writes packages/plugin-sdk/generated
//! cargo run -p sk-server --example gen_plugin_sdk -- --check   # exit 1 when something there is stale (CI)
//! ```

use std::path::Path;
use std::process::ExitCode;

use serde_json::{Map, Value, json};
use sk_core::plugins::{manifest, page};
use sk_protocol::ts::{declarations, type_of};
use sk_server::tools::{Mode, Need, answers, need_of, specs};

fn main() -> ExitCode {
    let check = std::env::args().any(|a| a == "--check");
    let to = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../packages/plugin-sdk/generated");
    let (types, needs) = tools();
    let pretty = |v: Value| format!("{v:#}\n");
    let files = [
        ("tools.d.ts", types),
        ("needs.json", pretty(needs)),
        ("plugin.schema.json", pretty(manifest::schema())),
        ("v1.js", page::V1_JS.to_owned()),
        ("v1.css", page::V1_CSS.to_owned()),
    ];
    let mut stale = false;
    for (name, text) in files {
        let (file, text) = (to.join(name), text.replace("\r\n", "\n"));
        let now = std::fs::read_to_string(&file).unwrap_or_default();
        if now.replace("\r\n", "\n") == text {
            continue;
        }
        if check {
            eprintln!(
                "packages/plugin-sdk/generated/{name} is stale: run `cargo run -p sk-server --example gen_plugin_sdk`"
            );
            stale = true;
        } else if let Err(e) =
            std::fs::create_dir_all(&to).and_then(|()| std::fs::write(&file, text))
        {
            eprintln!("cannot write {}: {e}", file.display());
            return ExitCode::FAILURE;
        }
    }
    ExitCode::from(u8::from(stale))
}

/// The TypeScript of the tools, and the permissions each needs.
fn tools() -> (String, Value) {
    let schema = answers::schema();
    let quoted = |p: &[manifest::Permission]| -> Vec<String> {
        p.iter().map(|p| format!("{:?}", p.as_str())).collect()
    };
    let mut out = String::from(
        "// Made from the program's own types (crates/sk-server/src/tools) by\n\
         // `cargo run -p sk-server --example gen_plugin_sdk`: do not edit by hand.\n\n",
    );
    out += &format!(
        "/** What a plugin can ask for in `[[permissions]]`. */\nexport type Permission = {};\n\n",
        quoted(&manifest::Permission::ALL).join(" | ")
    );
    out += &declarations(schema["$defs"].as_object().unwrap_or(&Map::new()));
    out += "/** Every tool of `sk.tools.call`: what it takes, and what it answers. */\nexport interface Tools {\n";
    let mut needs = Map::new();
    let listed = specs(Mode::App);
    for (name, t) in schema["tools"].as_object().into_iter().flatten() {
        let Some(need) = need_of(name) else { continue };
        let (any, all) = match need {
            Need::Any(p) => (p, &[][..]),
            Need::All(p) => (&[][..], p),
        };
        needs.insert(
            name.clone(),
            json!({
                "any": any.iter().map(|p| p.as_str()).collect::<Vec<_>>(),
                "all": all.iter().map(|p| p.as_str()).collect::<Vec<_>>(),
            }),
        );
        let words = [quoted(any).join(" or "), quoted(all).join(" and ")].concat();
        let what = listed
            .iter()
            .find(|s| s.name == name)
            .map_or("", |s| s.description);
        out += &format!("  /**\n   * {what}\n   *\n   * Needs {words}.\n   */\n")
            .replace("   * \n   *\n", "");
        out += &format!(
            "  {name}: {{ args: {}; answer: {} }};\n",
            type_of(&t["args"]),
            type_of(&t["answer"])
        );
    }
    out += "}\n";
    (out, needs.into())
}
