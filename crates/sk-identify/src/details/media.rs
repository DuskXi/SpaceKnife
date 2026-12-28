//! Films and sound: codecs, length, size of the picture.

use super::{Details, find};
use crate::source::{PAGE, Source};

const SIZE: (&str, &str) = ("media.width", "media.height");

fn duration(d: &mut Details, seconds: f64) {
    // up to a year
    if seconds > 0.0 && seconds < 3.2e7 {
        d.real("media.duration", (seconds * 1000.0).round() / 1000.0);
    }
}

fn channels(d: &mut Details, n: u64) {
    d.number("media.channels", Some(n).filter(|n| (1..=64).contains(n)));
}

fn rate(d: &mut Details, hertz: u64) {
    d.number(
        "media.sample_rate",
        Some(hertz).filter(|n| (4000..=6_000_000).contains(n)),
    );
}

/// Codecs by the four characters MP4, QuickTime and AVI use.
fn fourcc(c: [u8; 4]) -> Option<&'static str> {
    Some(match &c.map(|b| b.to_ascii_lowercase()) {
        b"avc1" | b"avc3" | b"h264" | b"x264" => "h264",
        b"hvc1" | b"hev1" | b"hevc" | b"h265" | b"dvh1" | b"dvhe" => "hevc",
        b"vvc1" | b"vvi1" => "vvc",
        b"av01" => "av1",
        b"vp08" | b"vp80" => "vp8",
        b"vp09" | b"vp90" => "vp9",
        b"mp4v" | b"xvid" | b"divx" | b"dx50" | b"fmp4" => "mpeg4",
        b"div3" | b"mp43" => "msmpeg4",
        b"mjpg" | b"mjpa" | b"jpeg" => "mjpeg",
        b"apch" | b"apcn" | b"apcs" | b"apco" | b"ap4h" | b"ap4x" => "prores",
        b"avdn" | b"avdh" => "dnxhd",
        b"brst" | b"brhq" | b"brlt" | b"brvn" => "braw",
        b"dvsd" | b"dvc " | b"dvcp" | b"dvhq" => "dv",
        b"mpg1" | b"m1v " => "mpeg1",
        b"mpg2" | b"m2v1" | b"xd5b" | b"xdv7" => "mpeg2",
        b"wmv1" | b"wmv2" | b"wmv3" | b"wmva" | b"wvc1" => "wmv",
        b"cfhd" => "cineform",
        b"mp4a" => "aac",
        b"ac-3" => "ac3",
        b"ec-3" => "eac3",
        b"alac" => "alac",
        b"opus" => "opus",
        b"flac" => "flac",
        b".mp3" => "mp3",
        b"samr" | b"sawb" => "amr",
        b"sowt" | b"twos" | b"lpcm" | b"in24" | b"in32" | b"fl32" | b"ipcm" | b"raw " => "pcm",
        b"encv" | b"enca" => "encrypted",
        _ => return None,
    })
}

/// Codecs by the number WAV, AVI and WMA use.
fn wave_codec(tag: u16) -> Option<&'static str> {
    Some(match tag {
        1 | 3 => "pcm",
        2 | 0x11 => "adpcm",
        0x50 => "mp2",
        0x55 => "mp3",
        0xff | 0x1600 | 0x1610 => "aac",
        0x160..=0x163 => "wma",
        0x2000 => "ac3",
        0x2001 => "dts",
        _ => return None,
    })
}

// --------------------------------------------------------------------------- MP4, QuickTime

struct Boxed {
    kind: [u8; 4],
    from: u64,
    to: u64,
}

/// The boxes between two places, by their headers alone.
fn boxes(s: &mut Source<'_>, mut at: u64, to: u64) -> Vec<Boxed> {
    let mut out = Vec::new();
    while out.len() < 64 && at < to {
        let (Some(size), Some(kind)) = (s.be32(at), s.exactly::<4>(at + 4)) else {
            break;
        };
        let (head, size) = match size {
            0 => (8, to - at),
            1 => match s.be64(at + 8) {
                Some(n) => (16, n),
                None => break,
            },
            n => (8, u64::from(n)),
        };
        let Some(end) = at.checked_add(size).filter(|e| size >= head && *e <= to) else {
            break;
        };
        out.push(Boxed {
            kind,
            from: at + head,
            to: end,
        });
        at = end;
    }
    out
}

fn inside(s: &mut Source<'_>, parent: &Boxed, kind: &[u8; 4]) -> Option<Boxed> {
    boxes(s, parent.from, parent.to)
        .into_iter()
        .find(|b| b.kind == *kind)
}

pub(super) fn mp4(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    let size = s.size();
    let moov = boxes(s, 0, size).into_iter().find(|b| b.kind == *b"moov")?;
    for part in boxes(s, moov.from, moov.to) {
        match &part.kind {
            b"mvhd" => {
                let long = s.exactly::<1>(part.from)? == [1];
                let at = part.from + if long { 20 } else { 12 };
                let scale = s.be32(at)?;
                let length = if long {
                    s.be64(at + 4)?
                } else {
                    u64::from(s.be32(at + 4)?)
                };
                // all ones: not known
                if scale > 0 && length < u64::from(u32::MAX) {
                    duration(d, length as f64 / f64::from(scale));
                }
            }
            b"trak" => {
                let Some(mdia) = inside(s, &part, b"mdia") else {
                    continue;
                };
                let parts = boxes(s, mdia.from, mdia.to);
                let find = |k: &[u8; 4]| parts.iter().find(|b| b.kind == *k);
                let (Some(hdlr), Some(minf)) = (find(b"hdlr"), find(b"minf")) else {
                    continue;
                };
                let kind = s.exactly::<4>(hdlr.from + 8)?;
                let Some(stbl) = inside(s, minf, b"stbl") else {
                    continue;
                };
                let Some(stsd) = inside(s, &stbl, b"stsd") else {
                    continue;
                };
                // the first description: size, codec, then its fields
                let entry = stsd.from + 8;
                let codec = s.exactly::<4>(entry + 4)?;
                match &kind {
                    b"vide" if d.get("media.video").is_none() => {
                        d.word("media.video", fourcc(codec));
                        d.dimensions(
                            SIZE,
                            u64::from(s.be16(entry + 32)?),
                            u64::from(s.be16(entry + 34)?),
                        );
                    }
                    b"soun" if d.get("media.audio").is_none() => {
                        d.word("media.audio", fourcc(codec));
                        channels(d, u64::from(s.be16(entry + 24)?));
                        rate(d, u64::from(s.be16(entry + 32)?));
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }
    Some(())
}

// --------------------------------------------------------------------------- Matroska, WebM

/// A number of EBML: its length is in its first bits. `id` keeps them. (number, bytes)
fn ebml(s: &mut Source<'_>, at: u64, id: bool) -> Option<(u64, u64)> {
    let [first] = s.exactly::<1>(at)?;
    let length = first.leading_zeros() as usize + 1;
    if length > if id { 4 } else { 8 } {
        return None;
    }
    let raw = s.upto(at, length);
    if raw.len() < length {
        return None;
    }
    let n = raw.iter().fold(0u64, |n, b| n << 8 | u64::from(*b));
    let n = if id { n } else { n & !(1 << (7 * length)) };
    // all ones: the element goes to the end
    let open = !id && n == (1 << (7 * length)) - 1;
    Some((if open { u64::MAX } else { n }, length as u64))
}

struct Element {
    id: u64,
    from: u64,
    to: u64,
}

fn elements(s: &mut Source<'_>, mut at: u64, to: u64, until: u64) -> Vec<Element> {
    let mut out = Vec::new();
    while out.len() < 64 && at < to {
        let Some((id, a)) = ebml(s, at, true) else {
            break;
        };
        let Some((size, b)) = ebml(s, at + a, false) else {
            break;
        };
        let from = at + a + b;
        if from > to {
            break;
        }
        let end = from.saturating_add(size).min(to);
        out.push(Element { id, from, to: end });
        if id == until {
            break;
        }
        at = end;
    }
    out
}

impl Element {
    fn whole(&self, s: &mut Source<'_>) -> Option<u64> {
        let b = s.upto(self.from, (self.to - self.from).min(8) as usize);
        (!b.is_empty()).then(|| b.iter().fold(0, |n, b| n << 8 | u64::from(*b)))
    }

    fn real(&self, s: &mut Source<'_>) -> Option<f64> {
        match self.to - self.from {
            4 => s
                .exactly(self.from)
                .map(|b| f64::from(f32::from_be_bytes(b))),
            8 => s.exactly(self.from).map(f64::from_be_bytes),
            _ => None,
        }
    }
}

pub(super) fn matroska(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    const CLUSTER: u64 = 0x1f43_b675;
    let size = s.size();
    let segment = elements(s, 0, size, 0x1853_8067)
        .into_iter()
        .find(|e| e.id == 0x1853_8067)?;
    for part in elements(s, segment.from, segment.to, CLUSTER) {
        match part.id {
            0x1549_a966 => {
                let (mut scale, mut length) = (1_000_000, None);
                for e in elements(s, part.from, part.to, 0) {
                    match e.id {
                        0x2a_d7b1 => scale = e.whole(s)?,
                        0x4489 => length = e.real(s),
                        0x7ba9 => {
                            let title = s.upto(e.from, (e.to - e.from).min(400) as usize);
                            d.text("media.title", &title);
                        }
                        _ => {}
                    }
                }
                duration(d, length.unwrap_or(0.0) * scale as f64 / 1e9);
            }
            0x1654_ae6b => {
                for track in elements(s, part.from, part.to, 0)
                    .into_iter()
                    .filter(|e| e.id == 0xae)
                {
                    let fields = elements(s, track.from, track.to, 0);
                    let get = |id: u64| fields.iter().find(|e| e.id == id);
                    let kind = get(0x83)?.whole(s)?;
                    let codec = get(0x86)?;
                    let codec = s.upto(codec.from, (codec.to - codec.from).min(32) as usize);
                    let codec = matroska_codec(&codec);
                    match kind {
                        1 if d.get("media.video").is_none() => {
                            d.word("media.video", codec);
                            let video = elements(s, get(0xe0)?.from, get(0xe0)?.to, 0);
                            let mut side = |id| video.iter().find(|e| e.id == id)?.whole(s);
                            if let (Some(w), Some(h)) = (side(0xb0), side(0xba)) {
                                d.dimensions(SIZE, w, h);
                            }
                        }
                        2 if d.get("media.audio").is_none() => {
                            d.word("media.audio", codec);
                            if let Some(audio) = get(0xe1) {
                                for e in elements(s, audio.from, audio.to, 0) {
                                    match e.id {
                                        0x9f => channels(d, e.whole(s)?),
                                        0xb5 => rate(d, e.real(s)? as u64),
                                        _ => {}
                                    }
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
    Some(())
}

fn matroska_codec(id: &[u8]) -> Option<&'static str> {
    const CODECS: &[(&[u8], &str)] = &[
        (b"V_MPEG4/ISO/AVC", "h264"),
        (b"V_MPEGH/ISO/HEVC", "hevc"),
        (b"V_MPEGI/ISO/VVC", "vvc"),
        (b"V_AV1", "av1"),
        (b"V_VP9", "vp9"),
        (b"V_VP8", "vp8"),
        (b"V_MPEG4", "mpeg4"),
        (b"V_MPEG2", "mpeg2"),
        (b"V_MPEG1", "mpeg1"),
        (b"V_PRORES", "prores"),
        (b"V_FFV1", "ffv1"),
        (b"V_THEORA", "theora"),
        (b"A_AAC", "aac"),
        (b"A_OPUS", "opus"),
        (b"A_VORBIS", "vorbis"),
        (b"A_FLAC", "flac"),
        (b"A_AC3", "ac3"),
        (b"A_EAC3", "eac3"),
        (b"A_TRUEHD", "truehd"),
        (b"A_DTS", "dts"),
        (b"A_PCM", "pcm"),
        (b"A_MPEG/L3", "mp3"),
        (b"A_MPEG/L2", "mp2"),
        (b"A_ALAC", "alac"),
    ];
    CODECS
        .iter()
        .find(|(c, _)| id.starts_with(c))
        .map(|(_, w)| *w)
}

// --------------------------------------------------------------------------- AVI, WAV

pub(super) fn avi(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    let head = s.upto(0, 2 * PAGE);
    let le32 = |at: usize| Some(u32::from_le_bytes(head.get(at..at + 4)?.try_into().ok()?));
    if head.get(24..28)? != b"avih" {
        return None;
    }
    d.dimensions(SIZE, u64::from(le32(64)?), u64::from(le32(68)?));
    // a long film counts all its frames in a place of its own
    let frames = match find(&head, b"dmlh") {
        Some(at) => le32(at + 8)?,
        None => le32(48)?,
    };
    duration(d, f64::from(le32(32)?) * f64::from(frames) / 1e6);
    let mut at = 0;
    for _ in 0..8 {
        at += find(head.get(at..)?, b"strh")? + 8;
        let kind = head.get(at..at + 4)?;
        let format = at + find(&head[at..], b"strf")? + 8;
        match kind {
            b"vids" => {
                let codec = head.get(format + 16..format + 20)?.try_into().ok()?;
                d.word("media.video", fourcc(codec));
            }
            b"auds" => wave(d, head.get(format..)?),
            _ => {}
        }
    }
    Some(())
}

/// A WAVEFORMATEX.
fn wave(d: &mut Details, f: &[u8]) {
    let le16 = |at: usize| f.get(at..at + 2).map(|b| u16::from_le_bytes([b[0], b[1]]));
    let tag = match le16(0) {
        Some(0xfffe) => le16(24), // the real one stands in the longer form
        t => t,
    };
    d.word("media.audio", tag.and_then(wave_codec));
    if let (Some(n), Some(low), Some(high)) = (le16(2), le16(4), le16(6)) {
        channels(d, u64::from(n));
        rate(d, u64::from(low) | u64::from(high) << 16);
    }
}

pub(super) fn wav(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    if s.exactly::<4>(8)? != *b"WAVE" {
        return None; // Sony's W64, whose lengths are of another kind
    }
    let (mut at, mut speed, mut long) = (12u64, 0u32, None);
    for _ in 0..64 {
        let (kind, size) = (s.exactly::<4>(at)?, s.le32(at + 4)?);
        match &kind {
            b"ds64" => long = s.le64(at + 16),
            b"fmt " => {
                let f = s.upto(at + 8, 40);
                wave(d, &f);
                speed = s.le32(at + 16)?;
            }
            b"data" => {
                let bytes = match (size, long) {
                    (u32::MAX, Some(n)) => n,
                    (u32::MAX, None) => return None,
                    (n, _) => u64::from(n),
                };
                if speed > 0 {
                    duration(d, bytes as f64 / f64::from(speed));
                }
                return Some(());
            }
            _ => {}
        }
        at = at.checked_add(8 + u64::from(size) + u64::from(size & 1))?;
    }
    None
}

// --------------------------------------------------------------------------- FLAC, Ogg, MP3

/// Where the sound begins behind an ID3 tag; 0 without one.
fn behind_tag(s: &mut Source<'_>) -> Option<u64> {
    let head = s.exactly::<10>(0)?;
    if !head.starts_with(b"ID3") {
        return Some(0);
    }
    let size = head[6..]
        .iter()
        .fold(0u64, |n, b| n << 7 | u64::from(b & 127));
    Some(10 + size + if head[5] & 0x10 != 0 { 10 } else { 0 })
}

pub(super) fn flac(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    d.word("media.audio", "flac");
    // some programs put an ID3 tag in front
    let at = behind_tag(s)?;
    let near = s.upto(at, 256);
    let at = at + find(&near, b"fLaC")? as u64;
    let bits = s.be64(at + 18)?;
    let hertz = bits >> 44;
    rate(d, hertz);
    channels(d, (bits >> 41 & 7) + 1);
    let samples = bits & 0xf_ffff_ffff;
    if hertz > 0 {
        duration(d, samples as f64 / hertz as f64);
    }
    Some(())
}

pub(super) fn ogg(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    let head = s.upto(0, PAGE);
    let serial = head.get(14..18)?;
    let start = 27 + usize::from(*head.get(26)?);
    let first = head.get(start..)?;
    let le16 = |at: usize| {
        first
            .get(at..at + 2)
            .map(|b| u64::from(u16::from_le_bytes([b[0], b[1]])))
    };
    let (hertz, skipped) = if first.starts_with(b"\x01vorbis") {
        d.word("media.audio", "vorbis");
        channels(d, u64::from(*first.get(11)?));
        let hertz = le16(12)? | le16(14)? << 16;
        rate(d, hertz);
        (hertz, 0)
    } else if first.starts_with(b"OpusHead") {
        d.word("media.audio", "opus");
        channels(d, u64::from(*first.get(9)?));
        (48_000, le16(10)?)
    } else if first.starts_with(b"\x80theora") {
        d.word("media.video", "theora");
        let side = |at: usize| {
            first
                .get(at..at + 3)
                .map(|b| u64::from(b[0]) << 16 | u64::from(b[1]) << 8 | u64::from(b[2]))
        };
        d.dimensions(SIZE, side(14)?, side(17)?);
        return Some(());
    } else {
        return None;
    };
    // the last page counts the samples up to its end, if it is of the same stream
    let from = s.size().saturating_sub(16 * 1024);
    let tail = s.upto(from, 16 * 1024);
    let last = tail.windows(4).rposition(|w| w == b"OggS")?;
    let page = tail.get(last..last + 27)?;
    if &page[14..18] == serial && hertz > 0 {
        let samples = u64::from_le_bytes(page[6..14].try_into().ok()?);
        if samples < 1 << 62 {
            duration(d, samples.saturating_sub(skipped) as f64 / hertz as f64);
        }
    }
    Some(())
}

pub(super) fn mp3(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    let mut at = behind_tag(s)?;
    // some programs leave a few empty bytes behind the tag
    let near = s.upto(at, PAGE);
    let skip = near.iter().position(|b| *b == 0xff)?;
    let frame = near.get(skip..)?;
    at += skip as u64;
    let f = crate::signatures::mpeg_frame(frame, 0)?;
    d.word("media.audio", if f.layer3 { "mp3" } else { "mp2" });
    rate(d, f.hertz as u64);
    let mono = frame.get(3)? >> 6 == 3;
    channels(d, if mono { 1 } else { 2 });
    let be32 = |at: usize| {
        frame
            .get(at..at + 4)
            .map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
    };
    // the encoder's note in the first frame: how many follow
    let side = match (f.version1, mono) {
        (true, false) => 36,
        (true, true) | (false, false) => 21,
        (false, true) => 13,
    };
    let frames = match frame.get(side..side + 4) {
        Some(b"Xing" | b"Info") => Some(be32(side + 4)?)
            .filter(|flags| flags & 1 != 0)
            .and_then(|_| be32(side + 8)),
        _ if frame.get(36..40) == Some(b"VBRI") => be32(50),
        _ => None,
    };
    if let Some(n) = frames {
        duration(d, f64::from(n) * f.samples as f64 / f.hertz as f64);
    } else if crate::signatures::mpeg_frame(frame, f.length).is_some_and(|g| g.bits == f.bits) {
        // none: every frame has the same rate
        let bytes = s.size().checked_sub(at)?;
        duration(d, bytes as f64 * 8.0 / f.bits as f64);
    }
    Some(())
}

// --------------------------------------------------------------------------- Flash, Windows Media

pub(super) fn flv(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    let head = s.upto(0, PAGE);
    let from = find(&head, b"onMetaData")?;
    // name, then 0 for a number, then the number
    let value = |name: &str| -> Option<f64> {
        let mut key = (name.len() as u16).to_be_bytes().to_vec();
        key.extend(name.as_bytes());
        key.push(0);
        let at = from + find(&head[from..], &key)? + key.len();
        Some(f64::from_be_bytes(head.get(at..at + 8)?.try_into().ok()?))
    };
    duration(d, value("duration").unwrap_or(0.0));
    if let (Some(w), Some(h)) = (value("width"), value("height")) {
        d.dimensions(SIZE, w as u64, h as u64);
    }
    d.word(
        "media.video",
        match value("videocodecid").map(|n| n as u32) {
            Some(2) => Some("h263"),
            Some(4 | 5) => Some("vp6"),
            Some(7) => Some("h264"),
            Some(12) => Some("hevc"),
            _ => None,
        },
    );
    d.word(
        "media.audio",
        match value("audiocodecid").map(|n| n as u32) {
            Some(2) => Some("mp3"),
            Some(10) => Some("aac"),
            _ => None,
        },
    );
    Some(())
}

pub(super) fn asf(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    const FILE: [u8; 4] = [0xa1, 0xdc, 0xab, 0x8c];
    const STREAM: [u8; 4] = [0x91, 0x07, 0xdc, 0xb7];
    const VIDEO: [u8; 4] = [0xc0, 0xef, 0x19, 0xbc];
    const AUDIO: [u8; 4] = [0x40, 0x9e, 0x69, 0xf8];
    let mut at = 30u64;
    for _ in 0..s.le32(24)?.min(64) {
        let (kind, size) = (s.exactly::<4>(at)?, s.le64(at + 16)?);
        match kind {
            FILE => {
                // units of 100 ns, with the time of the buffer (ms) in front
                let (play, buffer) = (s.le64(at + 64)?, s.le64(at + 80)?);
                duration(d, play as f64 / 1e7 - buffer as f64 / 1e3);
            }
            STREAM => match s.exactly::<4>(at + 24)? {
                VIDEO => {
                    d.dimensions(
                        SIZE,
                        u64::from(s.le32(at + 78)?),
                        u64::from(s.le32(at + 82)?),
                    );
                    d.word("media.video", fourcc(s.exactly::<4>(at + 78 + 11 + 16)?));
                }
                AUDIO => {
                    let f = s.upto(at + 78, 40);
                    wave(d, &f);
                }
                _ => {}
            },
            _ => {}
        }
        at = at.checked_add(size.max(24))?;
    }
    Some(())
}
