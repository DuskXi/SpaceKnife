//! The conclusion in words: what the file looks like, how that goes with its extension, or why it
//! was not looked at. Facts about the file; no verdict on it, no advice.

use sk_identify::kinds::{self, Kind};
use sk_identify::{Basis, Guess, Match};
use sk_protocol::classes::OTHER;
use sk_protocol::identify::{
    ExtensionMatch, IdentifiedFile, IdentifyBasis, IdentifyState, Sureness,
};

use super::Item;
use crate::classes::ClassTable;
use crate::i18n::{self, Language};
use crate::tr;

/// The kind's name in the interface language.
fn name(kind: &Kind) -> &'static str {
    match i18n::language() {
        Language::ZhCn => kind.zh,
        Language::En => kind.en,
    }
}

/// The class a type belongs to: its own, or where the user has put its usual extension.
pub(super) fn class_of(kind: &Kind, table: &ClassTable) -> String {
    let builtin = ClassTable::builtin();
    let owners = |t: &ClassTable| -> Vec<String> {
        let of = kind.usual_extension().map(|e| t.classes_of(e));
        of.unwrap_or_default()
            .into_iter()
            .map(str::to_owned)
            .collect()
    };
    let (now, shipped) = (owners(table), owners(&builtin));
    // an extension that always was another type's as well (`pdb`, `vhd`) says nothing of this one
    let shared = !shipped.is_empty() && !shipped.iter().any(|c| c == kind.class);
    if !shared
        && !now.iter().any(|c| c == kind.class)
        && let Some(chosen) = now.first()
    {
        return chosen.clone();
    }
    match table.index_of(kind.class) {
        Some(_) => kind.class.to_owned(),
        None => OTHER.to_owned(),
    }
}

pub(super) fn answer(
    item: &Item,
    ext: &str,
    looked: Result<Guess, (IdentifyState, String)>,
) -> IdentifiedFile {
    let usual = kinds::of_extension(ext).next();
    let mut out = IdentifiedFile {
        path: item.path.to_string_lossy().into_owned(),
        node: item.node,
        state: IdentifyState::Ok,
        text: String::new(),
        kind: None,
        name: String::new(),
        class_id: OTHER.to_owned(),
        basis: None,
        confidence: 0.0,
        sure: None,
        extension: ext.to_owned(),
        extension_name: usual.map(name).unwrap_or_default().to_owned(),
        extension_match: if ext.is_empty() {
            ExtensionMatch::None
        } else {
            ExtensionMatch::Unchecked
        },
    };
    let guess = match looked {
        Ok(guess) => guess,
        Err((state, said)) => {
            out.state = state;
            out.text = why_not(state, &said);
            return out;
        }
    };
    out.extension_match = match guess.extension {
        Match::NoExtension => ExtensionMatch::None,
        Match::Unknown => ExtensionMatch::Unknown,
        Match::Agrees => ExtensionMatch::Agrees,
        Match::Differs => ExtensionMatch::Differs,
        Match::Unchecked => ExtensionMatch::Unchecked,
    };
    out.basis = guess.basis.map(|b| match b {
        Basis::Signature => IdentifyBasis::Signature,
        Basis::Model => IdentifyBasis::Model,
        Basis::Text => IdentifyBasis::Text,
        Basis::Extension => IdentifyBasis::Extension,
    });
    if let Some(kind) = guess.kind {
        out.kind = Some(kind.id.to_owned());
        out.name = name(kind).to_owned();
        out.class_id = class_of(kind, &crate::classes::active());
        out.confidence = f64::from((guess.confidence * 1000.0).round()) / 1000.0;
        out.sure = Some(match guess.confidence {
            c if c >= 0.9 => Sureness::High,
            c if c >= 0.6 => Sureness::Medium,
            _ => Sureness::Low,
        });
    }
    out.text = sentence(&out);
    out
}

fn sentence(f: &IdentifiedFile) -> String {
    let (ext, usual) = (&f.extension, &f.extension_name);
    // a space before a Latin word, none between Chinese ones; the texts below leave it to the name
    let name = &match f.name.starts_with(|c: char| c.is_ascii()) {
        true => format!(" {}", f.name),
        false => f.name.clone(),
    };
    let looks = match f.sure {
        _ if f.kind.as_deref() == Some("blank") => tr!("开头和结尾都是 0"),
        None => tr!("看不出是什么"),
        _ if f.basis == Some(IdentifyBasis::Extension) => {
            // for text the contents agree at least that far
            return if f.extension_match == ExtensionMatch::Agrees {
                tr!(
                    "内容是文本；按扩展名 .{ext} 是{name}",
                    ext = ext,
                    name = name
                )
            } else {
                tr!(
                    "内容看不出是什么；按扩展名 .{ext} 应该是{name}",
                    ext = ext,
                    name = name
                )
            };
        }
        Some(Sureness::High) => tr!("看起来是{name}", name = name),
        Some(_) => tr!("可能是{name}", name = name),
    };
    match f.extension_match {
        ExtensionMatch::Differs if f.kind.is_none() => tr!(
            "扩展名是 .{ext}（{usual}），内容对不上，看不出是什么",
            ext = ext,
            usual = usual
        ),
        ExtensionMatch::Differs => tr!(
            "扩展名是 .{ext}（{usual}），{looks}",
            ext = ext,
            usual = usual,
            looks = looks
        ),
        ExtensionMatch::Agrees => tr!("{looks}，和扩展名 .{ext} 对得上", looks = looks, ext = ext),
        _ => looks,
    }
}

fn why_not(state: IdentifyState, said: &str) -> String {
    match state {
        IdentifyState::Ok => String::new(),
        IdentifyState::Empty => tr!("空文件"),
        IdentifyState::Missing => tr!("文件不在了"),
        IdentifyState::Denied => tr!("没有权限读取"),
        IdentifyState::Busy => tr!("另一个程序正在独占使用它，读不了"),
        IdentifyState::Online => tr!("内容只在云端，没有读取（读取会触发下载）"),
        IdentifyState::NotFile => tr!("不是普通文件，没有读取"),
        IdentifyState::Error => tr!("读取失败：{reason}", reason = said),
    }
}
