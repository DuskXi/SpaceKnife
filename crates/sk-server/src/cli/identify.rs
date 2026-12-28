//! `identify`: what files are, from their first and last bytes (docs/identify.md).

use std::path::PathBuf;

use clap::Args;
use sk_core::identify::{Item, Pace, identify};
use sk_core::tr;
use sk_protocol::identify::{IDENTIFY_MAX, IdentifiedFile, IdentifyResult, IdentifyState};

use super::{eprint_line, print_line};

#[derive(Debug, Args)]
pub struct IdentifyArgs {
    /// The files to look at (not folders).
    #[arg(required = true)]
    pub files: Vec<PathBuf>,
    /// Print the answers as JSON.
    #[arg(long)]
    pub json: bool,
}

/// 0 when every file was looked at (or is empty), else 1.
pub fn run(args: IdentifyArgs) -> i32 {
    super::apply_language();
    let (mut files, mut good) = (Vec::new(), true);
    // in portions, so that the answers come as they are found
    for part in args.files.chunks(IDENTIFY_MAX) {
        let items: Vec<Item> = part
            .iter()
            .map(|p| Item::path(sk_core::scan::normalise_root(&p.to_string_lossy())))
            .collect();
        let Some(mut found) = identify(&items, &Pace::default()) else {
            return 1; // nothing calls it off here
        };
        for (f, given) in found.iter_mut().zip(part) {
            good &= matches!(f.state, IdentifyState::Ok | IdentifyState::Empty);
            if !args.json {
                f.path = given.to_string_lossy().into_owned();
                print_line(&line(f));
                for d in &f.details {
                    print_line(&tr!(
                        "    {label}：{value}",
                        label = &d.label,
                        value = &d.shown
                    ));
                }
                // the file's own words: marked as such
                for t in &f.texts {
                    print_line(&tr!(
                        "    {label}：“{text}”",
                        label = &t.label,
                        text = &t.text
                    ));
                }
            }
        }
        files.append(&mut found);
    }
    if args.json {
        match serde_json::to_string_pretty(&IdentifyResult { files }) {
            Ok(text) => print_line(&text),
            Err(e) => {
                eprint_line(&e.to_string());
                return 1;
            }
        }
    }
    i32::from(!good)
}

fn line(f: &IdentifiedFile) -> String {
    match f.sure {
        Some(_) => tr!(
            "{path}：{text}（把握 {percent}%）",
            path = &f.path,
            text = &f.text,
            percent = (f.confidence * 100.0).floor() as i64
        ),
        None => tr!("{path}：{text}", path = &f.path, text = &f.text),
    }
}
