//! Photographs, astronomical images, and the size of common pictures.

use super::{Details, Value, find, moment};
use crate::source::{PAGE, Source};

const SIZE: (&str, &str) = ("image.width", "image.height");

fn letters(b: &[u8]) -> Vec<u8> {
    b.iter()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(u8::to_ascii_lowercase)
        .collect()
}

// --------------------------------------------------------------------------- astronomy

/// What kind of exposure it is, from the many ways programs write it.
fn frame(v: &[u8]) -> Option<&'static str> {
    let v = letters(v);
    let has = |w: &str| find(&v, w.as_bytes()).is_some();
    Some(if has("darkflat") || has("flatdark") {
        "dark_flat"
    } else if has("flat") {
        "flat"
    } else if has("dark") {
        "dark"
    } else if has("bias") || has("offset") || v == b"zero" {
        "bias"
    } else if has("light") || v == b"object" || v == b"science" {
        "light"
    } else {
        return None;
    })
}

/// The usual filters by the names they go by; another name is the owner's text.
fn filter(v: &[u8]) -> Option<&'static str> {
    Some(match letters(v).as_slice() {
        b"l" | b"lum" | b"luminance" => "L",
        b"r" | b"red" => "R",
        b"g" | b"green" => "G",
        b"b" | b"blue" => "B",
        b"ha" | b"halpha" | b"h" => "Ha",
        b"oiii" | b"o3" | b"o" => "OIII",
        b"sii" | b"s2" | b"s" => "SII",
        b"hb" | b"hbeta" => "Hb",
        b"nii" | b"n2" => "NII",
        b"clear" | b"none" | b"nofilter" | b"empty" => "clear",
        b"lextreme" | b"lenhance" | b"lultimate" | b"alpt" | b"nbz" | b"dualband" | b"duoband" => {
            "dual_band"
        }
        _ => return None,
    })
}

/// A keyword of a FITS header, which XISF files carry too.
fn keyword(d: &mut Details, name: &[u8], value: &[u8]) {
    let value = value.trim_ascii();
    let value = value
        .strip_prefix(b"'")
        .map_or(value, |v| v.split(|c| *c == b'\'').next().unwrap_or(v))
        .trim_ascii();
    let real = || std::str::from_utf8(value).ok()?.parse::<f64>().ok();
    let whole = || real().filter(|n| (1.0..1e7).contains(n)).map(|n| n as u64);
    match name {
        b"IMAGETYP" | b"FRAME" | b"FRAMETYP" | b"IMAGETYPE" => {
            d.word("image.frame", frame(value));
            if find(&letters(value), b"master").is_some() {
                d.flag("image.master", true);
            }
        }
        b"FILTER" if !value.is_empty() => match filter(value) {
            Some(f) => d.word("image.filter", f),
            None => d.text("image.filter_name", value),
        },
        b"EXPTIME" | b"EXPOSURE" => d.real("image.exposure", real()),
        b"DATE-OBS" => d.time("image.taken", moment(value)),
        b"STACKCNT" | b"NCOMBINE" => d.number("image.stacked", whole()),
        b"XBINNING" => d.number("image.binning", whole().filter(|n| *n <= 16)),
        b"CCD-TEMP" => {
            if let Some(t) = real().filter(|t| (-150.0..100.0).contains(t)) {
                d.put("image.sensor_temperature", Value::Real(t));
            }
        }
        b"OBJECT" => d.text("image.object", value),
        b"INSTRUME" => d.text("image.camera", value),
        b"TELESCOP" => d.text("image.telescope", value),
        _ => {}
    }
}

pub(super) fn fits(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    let head = s.upto(0, 12 * PAGE);
    let mut axes = [0u64; 3];
    let mut bits = None;
    for card in head.as_chunks::<80>().0 {
        if card.starts_with(b"END     ") {
            break;
        }
        if card[8..10] != *b"= " {
            continue; // a comment, or a long name of some program's own
        }
        let name = card[..8].trim_ascii_end();
        let value = &card[10..];
        // the comment stands behind a slash, which a quoted text may hold itself
        let plain = if value.trim_ascii_start().starts_with(b"'") {
            value
        } else {
            value.split(|c| *c == b'/').next().unwrap_or(value)
        };
        let number = || {
            std::str::from_utf8(plain.trim_ascii())
                .ok()?
                .parse::<i64>()
                .ok()
        };
        match name {
            b"NAXIS1" => axes[0] = number()?.try_into().ok()?,
            b"NAXIS2" => axes[1] = number()?.try_into().ok()?,
            b"NAXIS3" => axes[2] = number()?.try_into().ok()?,
            b"BITPIX" => {
                bits = number()
                    .and_then(|n| u64::try_from(n.abs()).ok())
                    .filter(|n| *n <= 64)
            }
            _ => keyword(d, name, plain),
        }
    }
    d.dimensions(SIZE, axes[0], axes[1]);
    d.number(
        "image.channels",
        Some(axes[2]).filter(|n| (1..=4096).contains(n)),
    );
    d.number("image.bits", bits);
    Some(())
}

/// The value of an attribute in an XML tag.
fn attribute<'a>(tag: &'a [u8], name: &str) -> Option<&'a [u8]> {
    let key = format!(" {name}=\"");
    let from = find(tag, key.as_bytes())? + key.len();
    let rest = &tag[from..];
    Some(&rest[..rest.iter().position(|c| *c == b'"')?])
}

pub(super) fn xisf(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    let length = s.le32(8)?;
    let header = s.upto(16, (length as usize).min(15 * PAGE));
    let mut image = false;
    // tags one after the other; of several images the first
    for piece in header.split(|c| *c == b'<').skip(1).take(4000) {
        let tag = piece.split(|c| *c == b'>').next().unwrap_or(piece);
        if tag.starts_with(b"Image ") {
            if image {
                break;
            }
            image = true;
            let geometry = attribute(tag, "geometry").unwrap_or(b"");
            let mut sizes = geometry
                .split(|c| *c == b':')
                .map(|n| std::str::from_utf8(n).ok()?.parse::<u64>().ok());
            if let (Some(Some(w)), Some(Some(h)), Some(Some(c))) =
                (sizes.next(), sizes.next(), sizes.next())
            {
                d.dimensions(SIZE, w, h);
                d.number("image.channels", Some(c).filter(|n| (1..=4096).contains(n)));
            }
            if let Some(kind) = attribute(tag, "imageType") {
                keyword(d, b"IMAGETYP", kind);
            }
        } else if tag.starts_with(b"FITSKeyword ") {
            if let (Some(name), Some(value)) = (attribute(tag, "name"), attribute(tag, "value")) {
                keyword(d, name, value);
            }
        } else if tag.starts_with(b"Property ")
            && attribute(tag, "id") == Some(b"Observation:Time:Start")
        {
            d.time("image.taken", attribute(tag, "value").and_then(moment));
        }
    }
    Some(())
}

pub(super) fn ser(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    d.dimensions(
        ("media.width", "media.height"),
        u64::from(s.le32(26)?),
        u64::from(s.le32(30)?),
    );
    d.number(
        "media.frames",
        Some(u64::from(s.le32(38)?)).filter(|n| (1..1 << 31).contains(n)),
    );
    // units of 100 ns since the year 1
    let ticks = s.le64(170)?;
    d.time(
        "image.taken",
        i64::try_from(ticks / 10_000_000)
            .ok()?
            .checked_sub(62_135_596_800),
    );
    d.text("image.camera", &s.exactly::<40>(82)?);
    d.text("image.telescope", &s.exactly::<40>(122)?);
    Some(())
}

// --------------------------------------------------------------------------- cameras

/// The makers of cameras, by how the name in the file begins.
const MAKERS: &[(&[u8], &str)] = &[
    (b"canon", "Canon"),
    (b"nikon", "Nikon"),
    (b"sony", "Sony"),
    (b"fujifilm", "Fujifilm"),
    (b"panasonic", "Panasonic"),
    (b"olympus", "Olympus"),
    (b"omdigital", "OM System"),
    (b"leica", "Leica"),
    (b"pentax", "Pentax"),
    (b"ricoh", "Ricoh"),
    (b"hasselblad", "Hasselblad"),
    (b"phaseone", "Phase One"),
    (b"sigma", "Sigma"),
    (b"dji", "DJI"),
    (b"gopro", "GoPro"),
    (b"apple", "Apple"),
    (b"samsung", "Samsung"),
    (b"google", "Google"),
    (b"huawei", "Huawei"),
    (b"honor", "Honor"),
    (b"xiaomi", "Xiaomi"),
    (b"oppo", "OPPO"),
    (b"vivo", "vivo"),
    (b"oneplus", "OnePlus"),
    (b"kodak", "Kodak"),
    (b"epson", "Epson"),
];

fn maker(d: &mut Details, name: &[u8]) {
    let name = letters(name);
    d.word(
        "image.maker",
        MAKERS
            .iter()
            .find(|(m, _)| name.starts_with(m))
            .map(|(_, w)| *w),
    );
}

/// Directories of further pictures looked at in one file: they may name each other, and themselves.
const PICTURES: usize = 16;

/// TIFF's directories, wherever in the file they begin.
struct Tiff {
    base: u64,
    little: bool,
}

struct Entry {
    tag: u16,
    kind: u16,
    count: u32,
    /// Where its value stands: in the entry itself when it is short
    at: u64,
}

impl Tiff {
    /// The byte order; the mark behind it is TIFF's or a camera maker's.
    fn open(s: &mut Source<'_>, base: u64) -> Option<Tiff> {
        let little = match &s.exactly::<2>(base)? {
            b"II" => true,
            b"MM" => false,
            _ => return None,
        };
        Some(Tiff { base, little })
    }

    fn u16(&self, s: &mut Source<'_>, at: u64) -> Option<u16> {
        if self.little { s.le16(at) } else { s.be16(at) }
    }

    fn u32(&self, s: &mut Source<'_>, at: u64) -> Option<u32> {
        if self.little { s.le32(at) } else { s.be32(at) }
    }

    fn entries(&self, s: &mut Source<'_>, offset: u32) -> Option<Vec<Entry>> {
        let from = self.base + u64::from(offset);
        let n = self.u16(s, from)?;
        if n == 0 || n > 512 {
            return None;
        }
        let mut out = Vec::new();
        // what can't be read any more is left out
        let all = s.upto(from + 2, 12 * usize::from(n));
        let two = |b: &[u8]| {
            let b = [b[0], b[1]];
            if self.little {
                u16::from_le_bytes(b)
            } else {
                u16::from_be_bytes(b)
            }
        };
        let four = |b: &[u8]| {
            let b = [b[0], b[1], b[2], b[3]];
            if self.little {
                u32::from_le_bytes(b)
            } else {
                u32::from_be_bytes(b)
            }
        };
        for (i, e) in (0u64..).zip(all.as_chunks::<12>().0) {
            let at = from + 2 + 12 * i;
            let (tag, kind, count) = (two(e), two(&e[2..]), four(&e[4..]));
            let width = match kind {
                1 | 2 | 6 | 7 => 1,
                3 | 8 => 2,
                4 | 9 | 11 | 13 => 4,
                5 | 10 | 12 => 8,
                _ => continue,
            };
            let at = if u64::from(count) * width <= 4 {
                at + 8
            } else {
                self.base + u64::from(four(&e[8..]))
            };
            out.push(Entry {
                tag,
                kind,
                count,
                at,
            });
        }
        Some(out)
    }

    fn number(&self, s: &mut Source<'_>, e: &Entry) -> Option<u32> {
        match e.kind {
            3 => self.u16(s, e.at).map(u32::from),
            4 | 13 => self.u32(s, e.at),
            _ => None,
        }
    }

    fn text(&self, s: &mut Source<'_>, e: &Entry) -> Vec<u8> {
        let b = s.upto(e.at, e.count.min(64) as usize);
        b.split(|c| *c == 0).next().unwrap_or(&[]).to_vec()
    }

    /// Camera, date, exposure; `picture`: also the largest picture's size.
    fn read(&self, s: &mut Source<'_>, d: &mut Details, picture: bool) -> Option<()> {
        let first = self.u32(s, self.base + 4)?;
        let main = self.entries(s, first)?;
        let mut largest = (0u64, 0u64);
        let mut measure = |t: &Tiff, s: &mut Source<'_>, list: &[Entry]| {
            let side = |s: &mut Source<'_>, tag| {
                list.iter()
                    .find(|e| e.tag == tag)
                    .and_then(|e| t.number(s, e))
                    .map_or(0, u64::from)
            };
            let (w, h) = (side(s, 256), side(s, 257));
            if w.saturating_mul(h) > largest.0.saturating_mul(largest.1) {
                largest = (w, h);
            }
        };
        measure(self, s, &main);
        let mut left = PICTURES;
        for e in &main {
            match e.tag {
                271 => maker(d, &self.text(s, e)),
                272 => {
                    let model = self.text(s, e);
                    d.text("image.camera", &model);
                }
                306 => {
                    let when = self.text(s, e);
                    d.time("image.taken", moment(&when));
                }
                // pictures of other sizes: the raw data of most cameras is one of them
                330 if picture => {
                    for i in 0..u64::from(e.count.min(6)) {
                        if left == 0 {
                            break;
                        }
                        left -= 1;
                        let at = self.u32(s, e.at + 4 * i)?;
                        if let Some(sub) = self.entries(s, at) {
                            measure(self, s, &sub);
                        }
                    }
                }
                _ => {}
            }
        }
        if picture {
            d.dimensions(SIZE, largest.0, largest.1);
        }
        let exif = main.iter().find(|e| e.tag == 34665)?;
        let at = self.number(s, exif)?;
        let time = self
            .entries(s, at)?
            .into_iter()
            .find(|e| e.tag == 33434 && e.kind == 5)?;
        let (n, of) = (self.u32(s, time.at)?, self.u32(s, time.at + 4)?);
        if of != 0 {
            d.real("image.exposure", f64::from(n) / f64::from(of));
        }
        Some(())
    }
}

pub(super) fn raw(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    let head = s.upto(0, PAGE);
    if head.starts_with(b"FUJIFILMCCD-RAW") {
        d.word("image.maker", "Fujifilm");
        d.text("image.camera", head.get(28..60)?.split(|c| *c == 0).next()?);
        return Some(());
    }
    // Canon's CR3 is a film's container with a TIFF directory in it
    let base = if head.get(4..8) == Some(b"ftyp") {
        find(&head, b"CMT1")? as u64 + 4
    } else {
        0
    };
    Tiff::open(s, base)?.read(s, d, true)
}

// --------------------------------------------------------------------------- common pictures

pub(super) fn png(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    if s.exactly::<4>(12)? != *b"IHDR" {
        return None;
    }
    d.dimensions(SIZE, u64::from(s.be32(16)?), u64::from(s.be32(20)?));
    Some(())
}

pub(super) fn gif(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    d.dimensions(SIZE, u64::from(s.le16(6)?), u64::from(s.le16(8)?));
    Some(())
}

pub(super) fn bmp(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    let (w, h) = if s.le32(14)? == 12 {
        (u64::from(s.le16(18)?), u64::from(s.le16(20)?))
    } else {
        // a negative height: from the top down
        (
            u64::from(s.le32(18)?),
            u64::from((s.le32(22)? as i32).unsigned_abs()),
        )
    };
    d.dimensions(SIZE, w, h);
    Some(())
}

pub(super) fn webp(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    let h = s.exactly::<30>(0)?;
    let le = |at: usize| u64::from(u16::from_le_bytes([h[at], h[at + 1]]));
    match &h[12..16] {
        b"VP8 " if h[23..26] == [0x9d, 1, 0x2a] => {
            d.dimensions(SIZE, le(26) & 0x3fff, le(28) & 0x3fff)
        }
        b"VP8L" if h[20] == 0x2f => {
            let bits = u32::from_le_bytes([h[21], h[22], h[23], h[24]]);
            d.dimensions(
                SIZE,
                u64::from(bits & 0x3fff) + 1,
                u64::from(bits >> 14 & 0x3fff) + 1,
            );
        }
        b"VP8X" => d.dimensions(
            SIZE,
            (le(24) | u64::from(h[26]) << 16) + 1,
            (le(27) | u64::from(h[29]) << 16) + 1,
        ),
        _ => return None,
    }
    Some(())
}

pub(super) fn psd(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    d.dimensions(SIZE, u64::from(s.be32(18)?), u64::from(s.be32(14)?));
    d.number(
        "image.bits",
        Some(u64::from(s.be16(22)?)).filter(|n| (1..=32).contains(n)),
    );
    Some(())
}

pub(super) fn jpeg(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    let mut at = 2u64;
    for _ in 0..64 {
        let [mark, kind] = s.exactly::<2>(at)?;
        if mark != 0xff {
            return None;
        }
        if kind == 0xff {
            at += 1; // filling
            continue;
        }
        let length = u64::from(s.be16(at + 2)?);
        match kind {
            // the frame: precision, height, width
            0xc0..=0xc3 | 0xc5..=0xc7 | 0xc9..=0xcb | 0xcd..=0xcf => {
                d.dimensions(SIZE, u64::from(s.be16(at + 7)?), u64::from(s.be16(at + 5)?));
                return Some(());
            }
            0xda | 0xd9 => return None,
            0xe1 if s.exactly::<6>(at + 4)? == *b"Exif\0\0" => {
                if let Some(t) = Tiff::open(s, at + 10) {
                    let _ = t.read(s, d, false);
                }
            }
            _ => {}
        }
        at = at.checked_add(2 + length.max(2))?;
    }
    None
}
