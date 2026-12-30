//! What a file is, told from its first and last bytes and checked against its extension.
//!
//! Three sources, in this order (docs/identify.md):
//!
//! 1. signatures: fixed marks of formats ([`signatures`]), which decide when there is one;
//! 2. Google Magika's model ([`model`]), for what has no mark: source code, documents made of
//!    text, a few binary formats. Its answer counts only when it fits what is certain about the
//!    bytes: text or not, and no format that would have shown its mark;
//! 3. the extension, when the contents say nothing.
//!
//! [`look`] adds the details a header holds: what a model is, the size of a virtual disk inside.
//!
//! This crate opens no file and keeps no state: bytes in, a conclusion out. It has no
//! dependencies, and one `unsafe` block (the call into the AVX2 build of a loop). Files are not
//! trusted: whatever the bytes, the answer comes in bounded time and memory.

pub mod details;
pub mod kinds;
pub mod model;
mod signatures;
pub mod source;

use details::Details;
use kinds::Kind;
use model::{END, INPUT, LABELS, PADDING};
use source::Source;

/// The most bytes wanted from each end of a file.
pub const SAMPLE: usize = 4096;

/// The two ends of a file: its first and last [`SAMPLE`] bytes, or all of it twice when it is
/// shorter.
#[derive(Clone, Copy, Debug)]
pub struct Sample<'a> {
    pub head: &'a [u8],
    pub tail: &'a [u8],
    pub size: u64,
}

impl<'a> Sample<'a> {
    /// The sample of a file that is all in memory.
    pub fn of(bytes: &'a [u8]) -> Sample<'a> {
        let n = bytes.len().min(SAMPLE);
        Sample {
            head: &bytes[..n],
            tail: &bytes[bytes.len() - n..],
            size: bytes.len() as u64,
        }
    }
}

/// What the answer rests on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Basis {
    /// Marks of the format in the contents
    Signature,
    /// Magika's model, from the contents
    Model,
    /// The contents are text, and no more is known of them
    Text,
    /// The file's extension alone
    Extension,
}

/// How the extension goes with the contents.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Match {
    /// The file has none
    NoExtension,
    /// It is not one we know
    Unknown,
    Agrees,
    Differs,
    /// The contents do not tell enough
    Unchecked,
}

/// The conclusion about one file.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Guess {
    /// None: neither the contents nor the extension say
    pub kind: Option<&'static Kind>,
    pub basis: Option<Basis>,
    /// The first and the last 4 KB are nothing but zeros, and more lies between
    pub zero_ends: bool,
    /// 0 to 1: how sure. 1 is a mark that hardly occurs by chance, never a promise.
    pub confidence: f32,
    pub extension: Match,
}

/// Extensions that say nothing about the contents.
const GENERIC: &str = "ab aux pb sig sys bin dat data img raw tmp temp bak old orig out db cache dump file res pack pak pkg asset assets \
    blob part partial crdownload download 001 rom image model map idx index sav save lock log 1 2 3";

/// Extensions whose files always carry a mark we know: without it, the file is something else.
const MARKED: &str = "png jpg jpeg gif webp bmp tif tiff heic heif avif psd ico exe dll msi zip 7z rar gz tgz bz2 xz zst \
    docx xlsx pptx jar apk epub pdf flac wav avi mkv webm mp4 mov sqlite sqlite3 parquet gguf safetensors npy npz h5 \
    vhdx vdi qcow2 wasm woff woff2 ttf otf lnk evtx rpm deb cab";

/// The model's labels that count only with their mark, which [`signatures`] would have found.
/// `iso` is here because its mark lies beyond the sample, and the model says it of any file that
/// starts empty.
const MARKED_LABELS: &str = "3gp ace ai apk applebplist bmp bzip cab cat chm coff crt crx deb dex dicom dmg doc docx dsstore dwg elf emf epub flac flv \
    gif gzip h5 hlp icns ico iso jar javabytecode jp2 jpeg lha lnk macho midi mkv mp3 mp4 mscompress msi npy npz nupkg odp ods odt \
    ogg one onnx otf outlook parquet pcap pdb pdf pebin pickle png postscript ppt pptx psd pythonbytecode pytorch qt rar rpm \
    rtf sevenzip snap sqlite squashfs stlbinary swf tar thumbsdb tiff torrent ttf wasm wav webm webp wmf woff woff2 xar xls xlsb \
    xlsx xpi xz zip";

fn listed(list: &str, word: &str) -> bool {
    list.split_ascii_whitespace().any(|w| w == word)
}

/// The model must be this sure where nothing but its answer speaks for a type. Magika's own
/// thresholds are 0.5 for most labels.
const SURE: f32 = 0.9;
/// The labels Magika itself accepts only from 0.95 on: they are its usual mistakes.
const STRICT_LABELS: &str = "ignorefile latex pascal";
/// And this sure of a kind of text the extension does not go with.
const VERY_SURE: f32 = 0.98;

/// What the file is. `ext`: its extension in lower case without the dot, empty for none. `model`
/// gives the scores for an input ([`model::Model::scores`]); it is called only when needed, so the
/// weights can be loaded there.
pub fn identify(
    sample: &Sample,
    ext: &str,
    model: impl FnOnce(&[u16; INPUT]) -> [f32; LABELS],
) -> Guess {
    let known: Vec<&'static Kind> = kinds::of_extension(ext).collect();
    let guess = by_contents(sample, ext, &known, model);
    with_extension(guess, sample, ext, &known)
}

/// [`identify`], a look at two places further on where a disc image and Btrfs have their marks,
/// and the details of what it is ([`details`]).
pub fn look(
    source: &mut Source<'_>,
    ext: &str,
    model: impl FnOnce(&[u16; INPUT]) -> [f32; LABELS],
) -> (Guess, Details) {
    let sample = source.sample();
    let known: Vec<&'static Kind> = kinds::of_extension(ext).collect();
    let mut guess = by_contents(&sample, ext, &known, model);
    // Both leave the start of the file empty, or to a boot program: only then is it worth the pages.
    let vague = guess.kind.is_none_or(|k| k.id == "disk");
    let empty = sample.head.len() == SAMPLE && sample.head[..512].iter().all(|b| *b == 0);
    if vague && (empty || ext == "iso" || guess.kind.is_some()) {
        if details::is_disc(source) {
            guess = answer("iso", Basis::Signature, 1.0);
        } else if empty && details::is_btrfs(source) {
            guess = answer("filesystem", Basis::Signature, 1.0);
        }
    }
    let guess = with_extension(guess, &sample, ext, &known);
    let mut details = match guess.kind {
        // told by the extension alone: the contents have nothing to say
        Some(k) if guess.basis != Some(Basis::Extension) => details::of(source, k.id),
        _ => Details::default(),
    };
    if guess.zero_ends {
        details.zero_ends();
    }
    (guess, details)
}

fn with_extension(mut guess: Guess, sample: &Sample, ext: &str, known: &[&'static Kind]) -> Guess {
    guess.extension = compare(&guess, sample, ext, known);
    if guess.kind.is_none()
        && sample.size > 0
        && guess.extension != Match::Differs
        && !listed(GENERIC, ext)
        && let Some(kind) = by_name(ext, known)
    {
        guess.kind = Some(kind);
        guess.basis = Some(Basis::Extension);
        guess.confidence = 0.3;
    }
    guess
}

/// Types whose files go by many names of other programs: only their own usual one speaks for them.
const BROAD: &str = "sqlite zip gzip zstd tar pebin dll driver efi dos ole pickle pytorch h5 elf \
    elfobject macho squashfs msdelta disk filesystem androidboot";

/// What the extension stands for when the contents are not text and say nothing: a type that is
/// not text, by its usual extension or, if it has a few, by another one.
fn by_name(ext: &str, known: &[&'static Kind]) -> Option<&'static Kind> {
    let usual = |k: &&&Kind| !k.text && k.usual_extension() == Some(ext);
    let first = known.first().filter(|k| !k.text && !listed(BROAD, k.id));
    known.iter().find(usual).or(first).copied()
}

const NOTHING: Guess = Guess {
    kind: None,
    basis: None,
    zero_ends: false,
    confidence: 0.0,
    extension: Match::Unchecked,
};

fn answer(id: &str, basis: Basis, confidence: f32) -> Guess {
    Guess {
        kind: kinds::by_id(id),
        basis: Some(basis),
        zero_ends: false,
        confidence,
        extension: Match::Unchecked,
    }
}

fn by_contents(
    sample: &Sample,
    ext: &str,
    known: &[&'static Kind],
    model: impl FnOnce(&[u16; INPUT]) -> [f32; LABELS],
) -> Guess {
    if sample.head.is_empty() {
        return NOTHING;
    }
    if sample.head.iter().chain(sample.tail).all(|b| *b == 0) {
        if sample.size <= (sample.head.len() + sample.tail.len()) as u64 {
            return answer("blank", Basis::Signature, 1.0);
        }
        // Discs and some disks begin with 32 KB of nothing. What lies between is not known.
        return Guess {
            zero_ends: true,
            ..NOTHING
        };
    }
    match signatures::find(sample) {
        Some(signatures::Found::Kind(id)) => return answer(id, Basis::Signature, 1.0),
        Some(signatures::Found::OneOf(base, options)) => {
            return one_of(sample, ext, base, options, Some(model));
        }
        Some(signatures::Found::Named(base, options)) => {
            return one_of(sample, ext, base, options, None::<fn(&_) -> _>);
        }
        Some(signatures::Found::Weak(id))
            if kinds::by_id(id).is_some_and(|k| k.has_extension(ext)) =>
        {
            return answer(id, Basis::Signature, 0.9);
        }
        _ => {}
    }

    let text = signatures::text(sample);
    let scores = features(sample).map(|x| model(&x));
    let best = scores.as_ref().map(|scores| {
        let (label, score) = top(scores, |_| true);
        (&kinds::KINDS[label], score)
    });
    // the model's answer, where it does not contradict the bytes
    let best = best.filter(|(k, _)| {
        k.text == text
            && !matches!(k.id, "randombytes" | "randomtxt" | "txt")
            && !listed(MARKED_LABELS, k.id)
            // zlib has a header of two bytes, with a checksum of its own
            && (k.id != "zlibstream" || zlib(sample.head))
    });
    if !text {
        return match best {
            Some((k, score)) if score >= if k.has_extension(ext) { 0.5 } else { needed(k) } => {
                answer(k.id, Basis::Model, score)
            }
            _ => NOTHING,
        };
    }
    let spoken = if listed(GENERIC, ext) { &[] } else { known };
    let said = spoken.iter().find(|k| k.text);
    match best {
        // the model takes modern JavaScript for TypeScript and back; the extension does not
        Some((k, score)) if matches!(k.id, "javascript" | "typescript") && score >= 0.5 => {
            let id = said
                .filter(|s| matches!(s.id, "javascript" | "typescript"))
                .map_or(k.id, |s| s.id);
            answer(id, Basis::Model, score)
        }
        Some((k, score)) if k.has_extension(ext) && score >= 0.5 => {
            answer(k.id, Basis::Model, score)
        }
        Some((k, score)) if score >= VERY_SURE && listed("html xml svg", k.id) => {
            answer(k.id, Basis::Model, score)
        }
        // Languages resemble each other more than an extension errs.
        best => match (said, best) {
            (Some(k), _) if k.id != "txt" => answer(k.id, Basis::Extension, 0.8),
            // a list of what to ignore goes by its name (".gitignore"), never by an extension
            (_, Some((k, _))) if k.id == "ignorefile" && !ext.is_empty() => {
                answer("txt", Basis::Text, 0.9)
            }
            (_, Some((k, score))) if score >= needed(k) => answer(k.id, Basis::Model, score),
            _ => answer("txt", Basis::Text, 0.9),
        },
    }
}

fn zlib(h: &[u8]) -> bool {
    matches!(h, [a, b, ..] if a & 15 == 8 && a >> 4 <= 7 && (u32::from(*a) << 8 | u32::from(*b)) % 31 == 0)
}

/// How sure the model has to be of a type the extension does not speak for.
fn needed(k: &Kind) -> f32 {
    if listed(STRICT_LABELS, k.id) {
        0.95
    } else {
        SURE
    }
}

/// The best label of those `take` accepts.
fn top(scores: &[f32; LABELS], take: impl Fn(usize) -> bool) -> (usize, f32) {
    let mut best = (0, 0.0);
    for (i, &v) in scores.iter().enumerate() {
        if v > best.1 && take(i) {
            best = (i, v);
        }
    }
    best
}

/// A container is certain; what is in it, the extension says, or else the model.
fn one_of(
    sample: &Sample,
    ext: &str,
    base: &'static str,
    options: &[&'static str],
    model: Option<impl FnOnce(&[u16; INPUT]) -> [f32; LABELS]>,
) -> Guess {
    let container = answer(base, Basis::Signature, 1.0);
    let kind = |id: &&&'static str| kinds::by_id(id);
    let usual = |k: Option<&'static Kind>| k.is_some_and(|k| k.usual_extension() == Some(ext));
    let has = |k: Option<&'static Kind>| k.is_some_and(|k| k.has_extension(ext));
    if options.is_empty() || (!ext.is_empty() && usual(container.kind)) {
        return container;
    }
    if !ext.is_empty() {
        if let Some(id) = options.iter().find(|o| usual(kind(o))) {
            return answer(id, Basis::Signature, 0.95);
        }
        if has(container.kind) {
            return container;
        }
        if let Some(id) = options.iter().find(|o| has(kind(o))) {
            return answer(id, Basis::Signature, 0.95);
        }
    }
    if let (Some(model), Some(x)) = (model, features(sample)) {
        let (label, score) = top(&model(&x), |i| options.contains(&kinds::KINDS[i].id));
        if score >= SURE {
            return answer(kinds::KINDS[label].id, Basis::Model, score);
        }
    }
    container
}

fn compare(guess: &Guess, sample: &Sample, ext: &str, known: &[&'static Kind]) -> Match {
    if ext.is_empty() {
        return Match::NoExtension;
    }
    if known.is_empty() {
        return Match::Unknown;
    }
    if guess.kind.is_some_and(|k| k.has_extension(ext)) {
        return Match::Agrees;
    }
    if listed(GENERIC, ext) || sample.size == 0 {
        return Match::Unchecked;
    }
    let sure = match guess.basis {
        Some(Basis::Signature) => match guess.kind {
            // any program may keep its files as XML or JSON, or leave them empty
            Some(k) if matches!(k.id, "blank" | "xml" | "json" | "jsonl") => listed(MARKED, ext),
            // Windows keeps what an update changed of a file under the file's own name
            Some(k) if k.id == "msdelta" => false,
            _ => true,
        },
        // text where a binary format should be
        Some(Basis::Text) => known.iter().all(|k| !k.text) && listed(MARKED, ext),
        Some(Basis::Model) => match guess.kind {
            Some(k) if k.text && known.iter().any(|k| k.text) => {
                // "Python" in a .txt is no contradiction
                guess.confidence >= VERY_SURE && !known.iter().any(|k| k.id == "txt")
            }
            Some(k) if k.text => listed(MARKED, ext),
            _ => guess.confidence >= SURE,
        },
        _ => listed(MARKED, ext),
    };
    if sure {
        Match::Differs
    } else {
        Match::Unchecked
    }
}

/// The model's input: the first and the last 1024 bytes, without the white space around the file.
/// None for a file with next to nothing in it.
pub fn features(sample: &Sample) -> Option<[u16; INPUT]> {
    let space = |b: &u8| b.is_ascii_whitespace() || *b == 0x0b;
    let start = sample.head.iter().position(|b| !space(b))?;
    let head = &sample.head[start..];
    if head.len() < 8 {
        return None;
    }
    let end = sample
        .tail
        .iter()
        .rposition(|b| !space(b))
        .map_or(0, |i| i + 1);
    let tail = &sample.tail[..end];
    let mut x = [PADDING; INPUT];
    for (to, from) in x[..END].iter_mut().zip(head) {
        *to = u16::from(*from);
    }
    let n = tail.len().min(END);
    for (to, from) in x[INPUT - n..].iter_mut().zip(&tail[tail.len() - n..]) {
        *to = u16::from(*from);
    }
    Some(x)
}
