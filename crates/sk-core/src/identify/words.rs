//! The conclusion in words: what the file looks like, how that goes with its extension, or why it
//! was not looked at. Facts about the file; no verdict on it, no advice.

use sk_identify::details::words::{self, Unit};
use sk_identify::details::{Details, Value};
use sk_identify::kinds::{self, Kind};
use sk_identify::{Basis, Match};
use sk_protocol::classes::OTHER;
use sk_protocol::identify::{
    ExtensionMatch, IdentifiedFile, IdentifyBasis, IdentifyDetail, IdentifyState, IdentifyText,
    Sureness,
};
use sk_protocol::settings::SettingValue;

use super::{Found, Item};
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
    looked: Result<Found, (IdentifyState, String)>,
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
        details: Vec::new(),
        texts: Vec::new(),
    };
    let (guess, details) = match looked {
        Ok(found) => found,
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
    out.text = sentence(&out, guess.zero_ends);
    describe(&mut out, &details);
    out
}

/// Chinese or English of a pair.
fn either(zh: &'static str, en: &'static str) -> &'static str {
    match i18n::language() {
        Language::ZhCn => zh,
        Language::En => en,
    }
}

/// The details in the order of [`words::KEYS`], with their names.
fn describe(out: &mut IdentifiedFile, d: &Details) {
    for k in words::KEYS {
        let label = either(k.zh, k.en).to_owned();
        if let Some(value) = d.get(k.key) {
            out.details.push(IdentifyDetail {
                key: k.key.to_owned(),
                shown: shown(value, k.unit),
                value: match value {
                    // beyond 2^63 there is no size of anything
                    Value::Number(n) => SettingValue::Int(i64::try_from(n).unwrap_or(i64::MAX)),
                    Value::Real(n) => SettingValue::Float(n),
                    Value::Flag(b) => SettingValue::Bool(b),
                    Value::Time(t) => SettingValue::Int(t),
                    Value::Word(w) => SettingValue::Str(w.to_owned()),
                },
                label,
            });
        } else if let Some(t) = d.texts.iter().find(|t| t.key == k.key) {
            out.texts.push(IdentifyText {
                key: k.key.to_owned(),
                label,
                text: t.value.clone(),
            });
        }
    }
}

fn shown(value: Value, unit: Unit) -> String {
    let plain = |n: f64| {
        let s = format!("{n:.3}");
        s.trim_end_matches('0').trim_end_matches('.').to_owned()
    };
    match (value, unit) {
        (Value::Flag(true), _) => tr!("是"),
        (Value::Flag(false), _) => tr!("否"),
        (Value::Word(w), _) => words::WORDS
            .iter()
            .find(|(word, _, _)| *word == w)
            .map_or(w, |(_, zh, en)| either(zh, en))
            .to_owned(),
        // the clock of whoever wrote the file: no zone is known, none is added
        (Value::Time(t), _) => chrono::DateTime::from_timestamp(t, 0)
            .map(|t| t.format("%Y-%m-%d %H:%M").to_string())
            .unwrap_or_default(),
        (Value::Number(n), Unit::Bytes) => crate::fmt::size(n as f64),
        (Value::Number(n), Unit::Count) => amount(n),
        (Value::Number(n), Unit::Hex) => format!("0x{n:X}"),
        (Value::Number(n), Unit::Pixels) => tr!("{n} 像素", n = n),
        (Value::Number(n), Unit::Hertz) => format!("{} kHz", plain(n as f64 / 1000.0)),
        (Value::Number(n), _) => n.to_string(),
        (Value::Real(n), Unit::Duration) => crate::fmt::duration(n),
        (Value::Real(n), Unit::Seconds) => tr!("{n} 秒", n = plain(n)),
        (Value::Real(n), Unit::Degrees) => format!("{} °C", plain(n)),
        (Value::Real(n), _) => plain(n),
    }
}

/// `8,192`, and from a million on in the way of the language: `81.9 亿`, `8.19 billion`.
fn amount(n: u64) -> String {
    let short = |of: f64| {
        let v = n as f64 / of;
        let s = format!("{v:.*}", if v < 10.0 { 2 } else { 1 });
        s.trim_end_matches('0').trim_end_matches('.').to_owned()
    };
    match (n, i18n::language()) {
        (0..1_000_000, _) => crate::fmt::count(n as i64),
        (..100_000_000, Language::ZhCn) => format!("{} 万", short(1e4)),
        (..1_000_000_000_000, Language::ZhCn) => format!("{} 亿", short(1e8)),
        (_, Language::ZhCn) => format!("{} 万亿", short(1e12)),
        (..1_000_000_000, Language::En) => format!("{} million", short(1e6)),
        (..1_000_000_000_000, Language::En) => format!("{} billion", short(1e9)),
        (_, Language::En) => format!("{} trillion", short(1e12)),
    }
}

/// `zeros`: both ends are nothing but zeros, and what lies between was not looked at.
fn sentence(f: &IdentifiedFile, zeros: bool) -> String {
    let (ext, usual) = (&f.extension, &f.extension_name);
    // a space before a Latin word, none between Chinese ones; the texts below leave it to the name
    let name = &match f.name.starts_with(|c: char| c.is_ascii()) {
        true => format!(" {}", f.name),
        false => f.name.clone(),
    };
    if f.basis == Some(IdentifyBasis::Extension) {
        return if zeros {
            tr!(
                "开头和结尾都是 0，看不出是什么；按扩展名 .{ext} 应该是{name}",
                ext = ext,
                name = name
            )
        } else if f.extension_match == ExtensionMatch::Agrees {
            // for text the contents agree at least that far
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
    let looks = match f.sure {
        _ if f.kind.as_deref() == Some("blank") => tr!("内容全是 0"),
        None if zeros => tr!("开头和结尾都是 0，看不出是什么"),
        None => tr!("看不出是什么"),
        Some(Sureness::High) => tr!("看起来是{name}", name = name),
        Some(_) => tr!("可能是{name}", name = name),
    };
    match f.extension_match {
        ExtensionMatch::Differs if f.kind.is_none() && !zeros => tr!(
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
