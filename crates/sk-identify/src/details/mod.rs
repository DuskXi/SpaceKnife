//! A few facts from the header of a file whose type is known: what a model is, how large a virtual
//! disk is inside, whether a picture is a dark frame (docs/identify.md, section 8).
//!
//! There are two kinds of them, and they never mix:
//!
//! * [`Fact`]: numbers, times, and words out of lists in this program. [`Value::Word`] holds a
//!   `&'static str`, so nothing written in a file can become one. Facts may be used anywhere: in
//!   file classes, in rules, by plugins and AI assistants.
//! * [`Text`]: what somebody wrote into the file (a model's title, the object in the picture, the
//!   camera's name). It is for the user's eyes only, as plain text, short, without control
//!   characters. It must not reach a plugin or an assistant: a file could carry instructions to it.
//!
//! What is not certain is left out. Formats are parsed, never run: a pickle is only searched for
//! names. Every length, count and offset from the file is checked before use, loops have fixed
//! limits, and at most [`crate::source::PAGES`] pages are read beyond the file's two ends.

mod disks;
mod media;
mod models;
mod other;
mod pictures;
pub mod words;

use crate::source::Source;

/// Most characters of a [`Text`].
pub const TEXT_MAX: usize = 120;
/// Most facts and texts of one file.
const MOST: usize = 24;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Value {
    Number(u64),
    Real(f64),
    Flag(bool),
    /// Seconds since 1970, as the file has it (mostly UTC)
    Time(i64),
    /// One of the words in [`words::WORDS`], or a format's own name for one of its fixed values
    Word(&'static str),
}

/// A fact about the contents; `key` is one of [`words::KEYS`].
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Fact {
    pub key: &'static str,
    pub value: Value,
}

/// Something written in the file; `key` is one of [`words::KEYS`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Text {
    pub key: &'static str,
    pub value: String,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Details {
    pub facts: Vec<Fact>,
    pub texts: Vec<Text>,
}

impl Details {
    pub fn get(&self, key: &str) -> Option<Value> {
        self.facts.iter().find(|f| f.key == key).map(|f| f.value)
    }

    pub fn is_empty(&self) -> bool {
        self.facts.is_empty() && self.texts.is_empty()
    }

    pub(crate) fn zero_ends(&mut self) {
        self.flag("file.zero_ends", true);
    }

    /// The first value for a key stays.
    fn put(&mut self, key: &'static str, value: Value) {
        if self.facts.len() < MOST && self.get(key).is_none() {
            self.facts.push(Fact { key, value });
        }
    }

    fn number(&mut self, key: &'static str, n: impl Into<Option<u64>>) {
        if let Some(n) = n.into() {
            self.put(key, Value::Number(n));
        }
    }

    fn word(&mut self, key: &'static str, w: impl Into<Option<&'static str>>) {
        if let Some(w) = w.into() {
            self.put(key, Value::Word(w));
        }
    }

    fn flag(&mut self, key: &'static str, on: bool) {
        self.put(key, Value::Flag(on));
    }

    fn real(&mut self, key: &'static str, n: impl Into<Option<f64>>) {
        if let Some(n) = n.into().filter(|n| n.is_finite() && *n >= 0.0 && *n < 1e12) {
            self.put(key, Value::Real(n));
        }
    }

    fn time(&mut self, key: &'static str, t: impl Into<Option<i64>>) {
        // 1980 to 2100: other dates are mistakes or empty fields
        if let Some(t) = t
            .into()
            .filter(|t| (315_532_800..4_102_444_800).contains(t))
        {
            self.put(key, Value::Time(t));
        }
    }

    /// Width and height of a picture or film.
    fn dimensions(&mut self, keys: (&'static str, &'static str), width: u64, height: u64) {
        if (1..1 << 24).contains(&width) && (1..1 << 24).contains(&height) {
            self.number(keys.0, width);
            self.number(keys.1, height);
        }
    }

    fn text(&mut self, key: &'static str, bytes: &[u8]) {
        let value = clean(&String::from_utf8_lossy(bytes));
        if !value.is_empty() && self.texts.len() < MOST && !self.texts.iter().any(|t| t.key == key)
        {
            self.texts.push(Text { key, value });
        }
    }
}

/// Text from a file as plain text: one line, no control characters, none that change the direction
/// of writing or can't be seen, not too long.
fn clean(s: &str) -> String {
    let unseen = |c: char| {
        c.is_control()
            || matches!(c, '\u{ad}' | '\u{34f}' | '\u{61c}' | '\u{115f}' | '\u{1160}' | '\u{17b4}' | '\u{17b5}'
                | '\u{180b}'..='\u{180f}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}'
                | '\u{2060}'..='\u{206f}' | '\u{3164}' | '\u{fe00}'..='\u{fe0f}' | '\u{feff}' | '\u{ffa0}'
                | '\u{fff0}'..='\u{fffd}' | '\u{e0000}'..='\u{e0fff}')
    };
    let mut out = String::new();
    let mut n = 0;
    for word in s
        .split(|c: char| c.is_whitespace() || c.is_control())
        .map(|w| w.chars().filter(|c| !unseen(*c)).collect::<String>())
        .filter(|w| !w.is_empty())
    {
        if n > 0 {
            // not for a space and nothing behind it
            if n + 1 >= TEXT_MAX {
                out.push('…');
                return out;
            }
            out.push(' ');
            n += 1;
        }
        for c in word.chars() {
            if n >= TEXT_MAX {
                out.push('…');
                return out;
            }
            out.push(c);
            n += 1;
        }
    }
    out
}

/// Seconds since 1970 of a date and time in digits: `2026-11-05T21:14:03`, `2026:11:05 21:14:03`,
/// `20261105`; a missing time is midnight.
fn moment(s: &[u8]) -> Option<i64> {
    let mut numbers = [0i64; 6];
    let mut digits: Vec<u8> = Vec::new();
    // one field after the other: four digits, then twos
    let mut rest = s.iter().copied().take(32).peekable();
    for (i, slot) in numbers.iter_mut().enumerate() {
        digits.clear();
        let wide = if i == 0 { 4 } else { 2 };
        while digits.len() < wide {
            match rest.peek() {
                Some(c) if c.is_ascii_digit() => {
                    digits.push(*c - b'0');
                    rest.next();
                }
                _ => break,
            }
        }
        if digits.len() < wide {
            if i < 3 {
                return None;
            }
            break;
        }
        *slot = digits.iter().fold(0, |n, d| n * 10 + i64::from(*d));
        if matches!(rest.peek(), Some(b'-' | b':' | b'/' | b' ' | b'T')) {
            rest.next();
        }
    }
    let [year, month, day, hour, minute, second] = numbers;
    if !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || hour > 23
        || minute > 59
        || second > 60
    {
        return None;
    }
    // days since 1970 in the Gregorian calendar, counting years from March
    let (y, m) = if month > 2 {
        (year, month - 3)
    } else {
        (year - 1, month + 9)
    };
    let days =
        365 * y + y.div_euclid(4) - y.div_euclid(100) + y.div_euclid(400) + (153 * m + 2) / 5 + day
            - 1
            - 719_468;
    Some(days * 86_400 + hour * 3600 + minute * 60 + second)
}

fn find(b: &[u8], what: &[u8]) -> Option<usize> {
    b.windows(what.len()).position(|w| w == what)
}

pub(crate) use disks::is_disc;

/// Whether Btrfs' first super block stands where it has to.
pub(crate) fn is_btrfs(s: &mut Source<'_>) -> bool {
    s.exactly::<8>(disks::BTRFS) == Some(*b"_BHRfS_M")
}

/// The details of a file of the type `id`.
pub fn of(source: &mut Source<'_>, id: &str) -> Details {
    let mut d = Details::default();
    let out = &mut d;
    // each stops where the file does not go on as it should; what it had found stays
    let _: Option<()> = match id {
        "gguf" => models::gguf(source, out),
        "safetensors" => models::safetensors(source, out),
        "pytorch" | "pickle" => models::pytorch(source, out),
        "onnx" => models::onnx(source, out),
        "npy" => models::npy(source, out),
        "vhd" => disks::vhd(source, out),
        "vhdx" => disks::vhdx(source, out),
        "vmdk" => disks::vmdk(source, out),
        "vdi" => disks::vdi(source, out),
        "qcow2" => disks::qcow(source, out),
        "hdd" => disks::parallels(source, out),
        "wim" => disks::wim(source, out),
        "iso" => disks::iso(source, out),
        "disk" => disks::partitions(source, out),
        "filesystem" => disks::filesystem(source, out),
        "swap" => disks::swap(source, out),
        "fits" => pictures::fits(source, out),
        "xisf" => pictures::xisf(source, out),
        "ser" => pictures::ser(source, out),
        "png" => pictures::png(source, out),
        "jpeg" => pictures::jpeg(source, out),
        "gif" => pictures::gif(source, out),
        "bmp" => pictures::bmp(source, out),
        "webp" => pictures::webp(source, out),
        "psd" => pictures::psd(source, out),
        "tiff" | "raw" => pictures::raw(source, out),
        "mp4" | "qt" | "m4a" | "3gp" => media::mp4(source, out),
        "mkv" | "webm" => media::matroska(source, out),
        "avi" => media::avi(source, out),
        "wav" => media::wav(source, out),
        "flac" => media::flac(source, out),
        "ogg" | "ogv" => media::ogg(source, out),
        "mp3" => media::mp3(source, out),
        "aac" => {
            out.word("media.audio", "aac");
            Some(())
        }
        "flv" => media::flv(source, out),
        "wmv" => media::asf(source, out),
        "sqlite" => other::sqlite(source, out),
        "pebin" | "dll" | "driver" | "efi" => other::pe(source, out),
        "elf" | "elfobject" | "coredump" => other::elf(source, out),
        "macho" => other::macho(source, out),
        "minidump" => other::minidump(source, out),
        "memorydump" => other::memorydump(source, out),
        "rpm" => other::rpm(source, out),
        _ => None,
    };
    d
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn moments() {
        assert_eq!(moment(b"2026-11-05T21:14:03.5"), Some(1_793_913_243));
        assert_eq!(moment(b"2000:03:01 00:00:00"), Some(951_868_800));
        assert_eq!(moment(b"19700101"), Some(0));
        assert_eq!(moment(b"2026-13-01"), None);
        assert_eq!(moment(b"0000:00:00 00:00:00"), None);
        assert_eq!(moment(b"last week"), None);
        assert_eq!(moment(b""), None);
    }

    #[test]
    fn text_is_plain() {
        assert_eq!(clean("  M 31\0\0 \n(two)\u{202e}\u{200b} "), "M 31 (two)");
        assert_eq!(clean("\u{202e}\u{7}\n"), "");
        assert_eq!(clean(&"长".repeat(500)).chars().count(), TEXT_MAX + 1);
        for words in ["a", "ab", "长长长"] {
            for n in 0..300 {
                let all = clean(&format!(
                    "{}{}",
                    "x".repeat(n),
                    format!(" {words}").repeat(99)
                ));
                assert!(all.chars().count() <= TEXT_MAX + 1, "{n} {words}");
                assert!(!all.contains(" …"), "{all}");
            }
        }
        assert_eq!(clean("<b>\u{e0041}ignore</b>"), "<b>ignore</b>");
    }
}
