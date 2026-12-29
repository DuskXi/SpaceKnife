//! Models and their data: GGUF, safetensors, PyTorch, ONNX, NumPy.

use super::{Details, find};
use crate::source::{PAGE, Source};

// --------------------------------------------------------------------------- GGUF

/// The architectures llama.cpp, Ollama and stable-diffusion.cpp write. The name in the file is a
/// text of its author: only one that is in this list counts.
const ARCHITECTURES: &[&str] = &[
    "llama",
    "llama4",
    "mllama",
    "deci",
    "falcon",
    "falcon-h1",
    "grok",
    "gpt2",
    "gptj",
    "gptneox",
    "gpt-oss",
    "gptoss",
    "mpt",
    "baichuan",
    "starcoder",
    "starcoder2",
    "refact",
    "bert",
    "nomic-bert",
    "nomic-bert-moe",
    "neo-bert",
    "jina-bert-v2",
    "jina-bert-v3",
    "modern-bert",
    "bloom",
    "stablelm",
    "qwen",
    "qwen2",
    "qwen2moe",
    "qwen2vl",
    "qwen25vl",
    "qwen3",
    "qwen3moe",
    "qwen3next",
    "qwen3vl",
    "qwen3vlmoe",
    "phi2",
    "phi3",
    "phimoe",
    "plamo",
    "plamo2",
    "codeshell",
    "orion",
    "internlm2",
    "minicpm",
    "minicpm3",
    "gemma",
    "gemma2",
    "gemma3",
    "gemma3n",
    "gemma-embedding",
    "mamba",
    "mamba2",
    "jamba",
    "xverse",
    "command-r",
    "cohere2",
    "dbrx",
    "olmo",
    "olmo2",
    "olmoe",
    "openelm",
    "arctic",
    "deepseek",
    "deepseek2",
    "chatglm",
    "glm4",
    "glm4moe",
    "bitnet",
    "t5",
    "t5encoder",
    "jais",
    "nemotron",
    "nemotron_h",
    "exaone",
    "exaone4",
    "rwkv6",
    "rwkv7",
    "granite",
    "granitemoe",
    "granitehybrid",
    "chameleon",
    "wavtokenizer-dec",
    "plm",
    "bailingmoe",
    "bailingmoe2",
    "dots1",
    "arcee",
    "ernie4_5",
    "ernie4_5-moe",
    "hunyuan-moe",
    "hunyuan-dense",
    "smollm3",
    "lfm2",
    "lfm2moe",
    "smallthinker",
    "seed_oss",
    "apertus",
    "minimax-m2",
    "cogvlm",
    "pangu-embedded",
    "mistral3",
    "kimi-linear",
    "clip",
    "whisper",
    "flux",
    "sd1",
    "sd3",
    "sdxl",
    "wan",
    "ltxv",
    "hidream",
    "cosmos",
    "lumina2",
    "auraflow",
    "qwen_image",
    "hunyuan-video",
    "z_image",
];

/// `general.file_type`: how most of the tensors are stored.
fn quantization(n: u64) -> Option<&'static str> {
    Some(match n {
        0 => "F32",
        1 => "F16",
        2 => "Q4_0",
        3 => "Q4_1",
        7 => "Q8_0",
        8 => "Q5_0",
        9 => "Q5_1",
        10 => "Q2_K",
        11 => "Q3_K_S",
        12 => "Q3_K_M",
        13 => "Q3_K_L",
        14 => "Q4_K_S",
        15 => "Q4_K_M",
        16 => "Q5_K_S",
        17 => "Q5_K_M",
        18 => "Q6_K",
        19 => "IQ2_XXS",
        20 => "IQ2_XS",
        21 => "Q2_K_S",
        22 => "IQ3_XS",
        23 => "IQ3_XXS",
        24 => "IQ1_S",
        25 => "IQ4_NL",
        26 => "IQ3_S",
        27 => "IQ3_M",
        28 => "IQ2_S",
        29 => "IQ2_M",
        30 => "IQ4_XS",
        31 => "IQ1_M",
        32 => "BF16",
        36 => "TQ1_0",
        37 => "TQ2_0",
        _ => return None,
    })
}

/// `7B`, `8x7B`, `270M` as a number of parameters: the experts times the size.
fn size_label(s: &[u8]) -> Option<u64> {
    let s = std::str::from_utf8(s).ok()?;
    let (experts, rest) = match s.split_once('x') {
        Some((n, rest)) => (
            n.parse::<u64>().ok().filter(|n| (1..=1024).contains(n))?,
            rest,
        ),
        None => (1, s),
    };
    let unit = match rest.chars().last()? {
        'K' => 1e3,
        'M' => 1e6,
        'B' => 1e9,
        'T' => 1e12,
        _ => return None,
    };
    let n = &rest[..rest.len() - 1];
    if n.is_empty() || n.len() > 6 || !n.bytes().all(|c| c.is_ascii_digit() || c == b'.') {
        return None;
    }
    let n: f64 = n.parse().ok()?;
    let n = experts as f64 * n * unit;
    (n > 0.0 && n < 1e15).then_some(n as u64)
}

pub(super) fn gguf(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    const STRING: u32 = 8;
    const ARRAY: u32 = 9;
    /// Bytes of a value of a fixed size.
    fn width(kind: u32) -> Option<u64> {
        Some(match kind {
            0 | 1 | 7 => 1,
            2 | 3 => 2,
            4..=6 => 4,
            10..=12 => 8,
            _ => return None,
        })
    }
    // version 1 had shorter lengths, and is gone
    if !(2..=3).contains(&s.le32(4)?) {
        return None;
    }
    let tensors = s.le64(8)?;
    let keys = s.le64(16)?;
    if tensors < 1 << 24 {
        d.number("model.tensors", tensors);
    }
    let mut at = 24u64;
    for _ in 0..keys.min(512) {
        let len = s.le64(at)?;
        if len > 256 {
            return None;
        }
        let key = s.upto(at + 8, len as usize);
        at = at.checked_add(8 + len)?;
        let kind = s.le32(at)?;
        at += 4;
        let value = at;
        let mut number = None;
        let mut string = Vec::new();
        match kind {
            STRING => {
                let len = s.le64(at)?;
                string = s.upto(at + 8, len.min(256) as usize);
                at = at.checked_add(8)?.checked_add(len)?;
            }
            ARRAY => {
                let (of, len) = (s.le32(at)?, s.le64(at + 4)?);
                at += 12;
                match width(of) {
                    // numbers are passed over without reading them
                    Some(w) => at = at.checked_add(len.checked_mul(w)?)?,
                    // a vocabulary of texts has to be read to its end: stop there
                    None if of == STRING && len <= 64 => {
                        for _ in 0..len {
                            let n = s.le64(at)?;
                            at = at.checked_add(8)?.checked_add(n)?;
                        }
                    }
                    None => return None,
                }
            }
            _ => {
                let w = width(kind)?;
                number = match kind {
                    0 | 7 => s.exactly::<1>(value).map(|b| u64::from(b[0])),
                    2 => s.le16(value).map(u64::from),
                    4 => s.le32(value).map(u64::from),
                    5 => s.le32(value).and_then(|n| u64::try_from(n as i32).ok()),
                    10 | 11 => s.le64(value).filter(|n| *n < 1 << 63),
                    _ => None,
                };
                at = at.checked_add(w)?;
            }
        }
        match key.as_slice() {
            b"general.architecture" => {
                let known = ARCHITECTURES
                    .iter()
                    .find(|a| a.as_bytes() == string)
                    .copied();
                d.word("model.architecture", known);
                if known.is_none() {
                    d.text("model.architecture_name", &string);
                }
            }
            b"general.type" => d.word(
                "model.part",
                match string.as_slice() {
                    b"adapter" => Some("adapter"),
                    b"mmproj" | b"projector" => Some("projector"),
                    b"vocab" => Some("vocabulary"),
                    b"imatrix" => Some("importance_matrix"),
                    _ => None,
                },
            ),
            b"general.file_type" => d.word("model.quantization", number.and_then(quantization)),
            b"general.parameter_count" => {
                d.number(
                    "model.parameters",
                    number.filter(|n| (1..1 << 50).contains(n)),
                );
            }
            b"general.size_label" if d.get("model.parameters").is_none() => {
                d.number("model.parameters_about", size_label(&string));
            }
            b"general.name" => d.text("model.title", &string),
            b"general.author" | b"general.organization" => d.text("model.author", &string),
            k if k.ends_with(b".context_length") => {
                d.number("model.context", number.filter(|n| (1..1 << 40).contains(n)));
            }
            k if k.ends_with(b".expert_count") => {
                d.number("model.experts", number.filter(|n| (2..=1024).contains(n)));
            }
            _ => {}
        }
    }
    Some(())
}

// --------------------------------------------------------------------------- what the tensors tell

/// What a set of tensors is, by their names; `all` of them, or only the first ones.
fn part_of(names: &[&[u8]], all: bool) -> Option<&'static str> {
    let any = |what: &[&str]| {
        names
            .iter()
            .any(|n| what.iter().any(|w| find(n, w.as_bytes()).is_some()))
    };
    let starts = |what: &[&str]| {
        names
            .iter()
            .any(|n| what.iter().any(|w| n.starts_with(w.as_bytes())))
    };
    if any(&[
        "lora_down.",
        "lora_up.",
        "lora_A.",
        "lora_B.",
        "lora_a.",
        "lora_b.",
        "hada_w1_a",
        "lokr_w1",
    ]) {
        return Some("lora");
    }
    if names.iter().any(|n| {
        matches!(
            *n,
            b"emb_params" | b"string_to_param" | b"clip_l" | b"clip_g"
        )
    }) {
        return Some("embedding");
    }
    if any(&[
        "control_model.",
        "controlnet_cond_embedding",
        "input_hint_block",
        "controlnet_blocks",
    ]) {
        return Some("controlnet");
    }
    let picture = any(&["model.diffusion_model."]);
    let others = starts(&[
        "first_stage_model.",
        "cond_stage_model.",
        "conditioner.",
        "text_encoders.",
        "vae.",
    ]);
    if picture || others {
        // of a picture model with everything in it; the parts alone only when all names were seen
        return if picture && others || (others && !all) {
            Some("checkpoint")
        } else if picture && all {
            Some("diffusion")
        } else {
            None
        };
    }
    if any(&["down_blocks.", "up_blocks."])
        && any(&["time_embedding.", "transformer_blocks.", "conv_norm_out."])
        || starts(&[
            "double_blocks.",
            "single_blocks.",
            "transformer_blocks.",
            "single_transformer_blocks.",
            "joint_blocks.",
        ])
    {
        // a VAE of the diffusers kind has both an encoder and a decoder
        if !starts(&["encoder.", "decoder."]) {
            return Some("diffusion");
        }
    }
    if any(&[
        "quant_conv",
        "encoder.down.",
        "decoder.up.",
        "decoder.up_blocks.",
        "encoder.down_blocks.",
    ]) && starts(&["encoder.", "decoder.", "quant_conv", "post_quant_conv"])
    {
        return Some("vae");
    }
    if any(&[
        "text_model.encoder.layers.",
        "encoder.block.0.layer.",
        "encoder.layer.0.attention.",
    ]) {
        return Some("text_encoder");
    }
    if any(&[
        "model.layers.",
        "lm_head.",
        "transformer.h.",
        "embed_tokens.",
        "gpt_neox.layers.",
        "backbone.layers.",
    ]) {
        return Some("language_model");
    }
    None
}

// --------------------------------------------------------------------------- safetensors

/// Just enough JSON for a header that may be cut off: strings, numbers, and skipping the rest.
struct Json<'a> {
    b: &'a [u8],
    at: usize,
}

impl<'a> Json<'a> {
    fn space(&mut self) {
        while self.b.get(self.at).is_some_and(u8::is_ascii_whitespace) {
            self.at += 1;
        }
    }

    /// Takes `c` if it is next.
    fn take(&mut self, c: u8) -> bool {
        self.space();
        let is = self.b.get(self.at) == Some(&c);
        self.at += usize::from(is);
        is
    }

    /// The inside of a string, escapes left as they are.
    fn string(&mut self) -> Option<&'a [u8]> {
        if !self.take(b'"') {
            return None;
        }
        let from = self.at;
        loop {
            match self.b.get(self.at)? {
                b'"' => break,
                b'\\' => self.at += 2,
                _ => self.at += 1,
            }
        }
        self.at += 1;
        self.b.get(from..self.at - 1)
    }

    fn number(&mut self) -> Option<u64> {
        self.space();
        let mut n = None;
        while let Some(c) = self.b.get(self.at).filter(|c| c.is_ascii_digit()) {
            n = Some(
                n.unwrap_or(0u64)
                    .checked_mul(10)?
                    .checked_add(u64::from(c - b'0'))?,
            );
            self.at += 1;
        }
        // a number at the very end may go on beyond it
        n.filter(|_| self.at < self.b.len())
    }

    /// `[1, 2, 3]`, all numbers.
    fn numbers(&mut self) -> Option<Vec<u64>> {
        if !self.take(b'[') {
            return None;
        }
        let mut out = Vec::new();
        if self.take(b']') {
            return Some(out);
        }
        while out.len() < 32 {
            out.push(self.number()?);
            if self.take(b']') {
                return Some(out);
            }
            if !self.take(b',') {
                return None;
            }
        }
        None
    }
}

/// The text of a JSON string without its escapes; those that stand for no visible character become
/// a space.
fn plain(b: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut at = 0;
    while let Some(c) = b.get(at).filter(|_| out.len() < 1000) {
        at += 1;
        if *c != b'\\' {
            out.push(*c);
            continue;
        }
        match b.get(at) {
            Some(c @ (b'"' | b'\\' | b'/')) => out.push(*c),
            Some(b'u') => {
                let code = b
                    .get(at + 1..at + 5)
                    .and_then(|h| std::str::from_utf8(h).ok());
                let c = code
                    .and_then(|h| u32::from_str_radix(h, 16).ok())
                    .and_then(char::from_u32);
                out.extend(c.unwrap_or(' ').to_string().bytes());
                at += 4;
            }
            _ => out.push(b' '),
        }
        at += 1;
    }
    out
}

/// (the header's name, ours, bits)
const DTYPES: &[(&[u8], &str, u64)] = &[
    (b"BOOL", "bool", 8),
    (b"U8", "u8", 8),
    (b"I8", "i8", 8),
    (b"F8_E5M2", "f8", 8),
    (b"F8_E4M3", "f8", 8),
    (b"U16", "u16", 16),
    (b"I16", "i16", 16),
    (b"F16", "f16", 16),
    (b"BF16", "bf16", 16),
    (b"U32", "u32", 32),
    (b"I32", "i32", 32),
    (b"F32", "f32", 32),
    (b"U64", "u64", 64),
    (b"I64", "i64", 64),
    (b"F64", "f64", 64),
];

pub(super) fn safetensors(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    let length = s.le64(0)?;
    if length > s.size().checked_sub(8)? {
        return None;
    }
    let header = s.upto(8, length.min(1 << 20) as usize);
    let whole = header.len() as u64 == length;
    let mut j = Json { b: &header, at: 0 };
    let mut names: Vec<&[u8]> = Vec::new();
    let mut by_dtype: Vec<(usize, u64)> = Vec::new(); // index in DTYPES, bytes
    let (mut parameters, mut odd) = (0u64, false);
    if !j.take(b'{') {
        return None;
    }
    // None ends the loop at the first thing that is cut off
    let read_all = (|| -> Option<()> {
        if j.take(b'}') {
            return Some(());
        }
        loop {
            let name = j.string()?;
            if !j.take(b':') || !j.take(b'{') {
                return None;
            }
            if name == b"__metadata__" {
                // texts only, by the author
                while !j.take(b'}') {
                    let key = j.string()?;
                    if !j.take(b':') {
                        return None;
                    }
                    let value = j.string()?;
                    match key {
                        b"modelspec.title" | b"ss_output_name" => {
                            d.text("model.title", &plain(value))
                        }
                        b"modelspec.author" => d.text("model.author", &plain(value)),
                        _ => {}
                    }
                    j.take(b',');
                }
            } else {
                let (mut dtype, mut shape) = (None, None);
                while !j.take(b'}') {
                    let key = j.string()?;
                    if !j.take(b':') {
                        return None;
                    }
                    match key {
                        b"dtype" => {
                            let v = j.string()?;
                            dtype = DTYPES.iter().position(|(n, _, _)| *n == v);
                        }
                        b"shape" => shape = Some(j.numbers()?),
                        _ => {
                            j.numbers()?;
                        }
                    }
                    j.take(b',');
                }
                let count = shape?.iter().try_fold(1u64, |a, n| a.checked_mul(*n))?;
                match dtype {
                    Some(t) => {
                        let bytes = count.checked_mul(DTYPES[t].2 / 8)?;
                        parameters = parameters.checked_add(count)?;
                        match by_dtype.iter_mut().find(|(i, _)| *i == t) {
                            Some((_, n)) => *n = n.checked_add(bytes)?,
                            None => by_dtype.push((t, bytes)),
                        }
                    }
                    None => odd = true, // packed in a way of its own
                }
                names.push(name);
            }
            if j.take(b'}') {
                return Some(());
            }
            if !j.take(b',') {
                return None;
            }
        }
    })()
    .is_some();
    let all = whole && read_all;
    let largest = by_dtype
        .iter()
        .max_by_key(|(_, n)| *n)
        .map(|(t, _)| DTYPES[*t]);
    if let Some((_, word, bits)) = largest {
        if all {
            d.word("model.dtype", word);
            d.number("model.tensors", names.len() as u64);
            if !odd {
                d.number("model.parameters", parameters);
            }
        } else if by_dtype.len() == 1 && names.len() >= 20 && !odd {
            // the header goes on; so far everything was of one type, and so the size tells
            d.word("model.dtype", word);
            d.number(
                "model.parameters_about",
                (s.size() - 8 - length) / (bits / 8),
            );
        }
    }
    d.word("model.part", part_of(&names, all));
    Some(())
}

// --------------------------------------------------------------------------- PyTorch

/// What a walk over a pickle's opcodes found. Nothing is built or called: the arguments are only
/// stepped over.
#[derive(Default)]
struct Pickle<'a> {
    strings: Vec<&'a [u8]>,
    /// `module\nname` of the classes and functions it would load
    globals: Vec<&'a [u8]>,
    /// Where its STOP was, if it came
    end: Option<usize>,
}

fn walk(b: &[u8]) -> Pickle<'_> {
    let mut p = Pickle::default();
    let mut at = 0usize;
    let line = |at: usize| {
        b.get(at..)?
            .iter()
            .take(512)
            .position(|c| *c == b'\n')
            .map(|n| at + n + 1)
    };
    let mut step = |at: &mut usize| -> Option<bool> {
        let op = *b.get(*at)?;
        *at += 1;
        let counted = |at: usize, wide: usize| -> Option<(usize, usize)> {
            let raw = b.get(at..at + wide)?;
            let n = raw.iter().rev().fold(0u64, |n, c| n << 8 | u64::from(*c));
            Some((at + wide, usize::try_from(n).ok()?))
        };
        // (bytes of a fixed argument) or a counted one
        let skip = match op {
            b'.' => return Some(true),
            b'('
            | b'0'
            | b'1'
            | b'2'
            | b')'
            | b']'
            | b'}'
            | b'N'
            | b'R'
            | b'a'
            | b'b'
            | b'd'
            | b'e'
            | b'l'
            | b'o'
            | b's'
            | b't'
            | b'u'
            | b'Q'
            | 0x81
            | 0x85..=0x89
            | 0x8f..=0x94
            | 0x97
            | 0x98 => 0,
            b'K' | b'q' | b'h' | 0x80 | 0x82 => 1,
            b'M' | 0x83 => 2,
            b'J' | b'r' | b'j' | 0x84 => 4,
            b'G' | 0x95 => 8,
            b'I' | b'L' | b'F' | b'S' | b'V' | b'P' | b'p' | b'g' => {
                *at = line(*at)?;
                0
            }
            b'c' | b'i' => {
                let from = *at;
                *at = line(line(*at)?)?;
                if p.globals.len() < 256 {
                    p.globals.push(&b[from..*at - 1]);
                }
                0
            }
            b'X' | b'U' | b'T' | b'B' | b'C' | 0x8a | 0x8b | 0x8c | 0x8d | 0x8e | 0x96 => {
                let wide = match op {
                    b'U' | b'C' | 0x8a | 0x8c => 1,
                    0x8d | 0x8e | 0x96 => 8,
                    _ => 4,
                };
                let (from, n) = counted(*at, wide)?;
                let text = b.get(from..from.checked_add(n)?)?;
                if matches!(op, b'X' | b'U' | 0x8c) && n <= 300 && p.strings.len() < 20_000 {
                    p.strings.push(text);
                }
                *at = from;
                n
            }
            _ => return None,
        };
        *at = at.checked_add(skip)?;
        (*at <= b.len()).then_some(false)
    };
    loop {
        match step(&mut at) {
            Some(false) => {}
            Some(true) => {
                p.end = Some(at);
                return p;
            }
            None => return p,
        }
    }
}

/// Texts in a piece of a pickle that starts anywhere: a length, then as many plain characters.
fn loose(b: &[u8]) -> Vec<&[u8]> {
    let mut out = Vec::new();
    for at in 0..b.len() {
        let (from, n) = match b[at] {
            b'X' if at + 5 <= b.len() => {
                let n = u32::from_le_bytes([b[at + 1], b[at + 2], b[at + 3], b[at + 4]]);
                (at + 5, n as usize)
            }
            0x8c if at + 2 <= b.len() => (at + 2, usize::from(b[at + 1])),
            _ => continue,
        };
        if (3..=200).contains(&n)
            && let Some(t) = b.get(from..from + n)
            && t.iter().all(u8::is_ascii_graphic)
        {
            out.push(t);
        }
    }
    out
}

/// Names only the state of an optimizer has.
fn of_an_optimizer(name: &[u8]) -> bool {
    matches!(
        name,
        b"exp_avg"
            | b"exp_avg_sq"
            | b"max_exp_avg_sq"
            | b"momentum_buffer"
            | b"square_avg"
            | b"param_groups"
    )
}

/// The libraries whose objects a pickle holds, the telling ones first.
const LIBRARIES: &[(&[u8], &str)] = &[
    (b"sklearn.", "scikit-learn"),
    (b"xgboost.", "xgboost"),
    (b"lightgbm.", "lightgbm"),
    (b"catboost.", "catboost"),
    (b"pandas.", "pandas"),
    (b"torch", "pytorch"),
    (b"numpy", "numpy"),
];

fn judge(d: &mut Details, strings: &[&[u8]], globals: &[&[u8]], all: bool) {
    let library = LIBRARIES
        .iter()
        .find(|(m, _)| globals.iter().any(|g| g.starts_with(m)));
    d.word("model.library", library.map(|(_, w)| *w));
    let tensors = strings
        .iter()
        .any(|n| n.ends_with(b".weight") || n.ends_with(b".bias"));
    let torch = library.is_none_or(|(_, w)| *w == "pytorch");
    if strings.iter().any(|n| of_an_optimizer(n)) {
        d.word("model.content", "training");
        if all && !tensors {
            d.word("model.part", "optimizer");
            return;
        }
    } else if all && tensors && torch {
        // everything was seen, and there is no optimizer in it
        d.word("model.content", "weights");
    }
    if torch {
        d.word("model.part", part_of(strings, all));
    }
    // one kind of storage throughout
    if all {
        const STORAGES: &[(&[u8], &str)] = &[
            (b"torch\nFloatStorage", "f32"),
            (b"torch\nHalfStorage", "f16"),
            (b"torch\nBFloat16Storage", "bf16"),
            (b"torch\nDoubleStorage", "f64"),
        ];
        let mut found = STORAGES.iter().filter(|(g, _)| globals.contains(g));
        if let (Some((_, w)), None) = (found.next(), found.next()) {
            d.word("model.dtype", *w);
        }
    }
}

pub(super) fn pytorch(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    /// Read from each end of a long pickle.
    const EACH: usize = 6 * PAGE;
    if s.exactly::<2>(0)? != *b"PK" {
        // a pickle by itself, or PyTorch's old format: four of them, the last with the names
        let b = s.upto(0, 12 * PAGE);
        let old = b.starts_with(&[0x80, 2, 0x8a, 10]);
        let mut from = 0;
        for _ in 0..if old { 3 } else { 0 } {
            from += walk(&b[from..]).end?;
        }
        let p = walk(&b[from..]);
        judge(d, &p.strings, &p.globals, p.end.is_some());
        return Some(());
    }
    // the ZIP's directory names the pickle, its size and its place
    let tail = s.upto(s.size().saturating_sub(PAGE as u64), PAGE);
    let end = tail.windows(4).rposition(|w| w == b"PK\x05\x06")?;
    let at = s.size() - tail.len() as u64 + end as u64;
    let mut directory = u64::from(s.le32(at + 16)?);
    if directory == u64::from(u32::MAX) {
        let locator = at.checked_sub(20)?;
        if s.exactly::<4>(locator)? != *b"PK\x06\x07" {
            return None;
        }
        let record = s.le64(locator + 8)?;
        if s.exactly::<4>(record)? != *b"PK\x06\x06" {
            return None;
        }
        directory = s.le64(record.checked_add(48)?)?;
    }
    let mut entry = directory;
    for _ in 0..8 {
        if s.exactly::<4>(entry)? != *b"PK\x01\x02" {
            return None;
        }
        let (method, length) = (s.le16(entry + 10)?, u64::from(s.le32(entry + 24)?));
        let (name, extra, comment) = (
            s.le16(entry + 28)?,
            s.le16(entry + 30)?,
            s.le16(entry + 32)?,
        );
        let place = u64::from(s.le32(entry + 42)?);
        let named = s.upto(entry + 46, usize::from(name).min(512));
        entry = entry.checked_add(46 + u64::from(name) + u64::from(extra) + u64::from(comment))?;
        if !named.ends_with(b"data.pkl") {
            continue;
        }
        // stored as it is, as PyTorch does it
        if method != 0 || s.exactly::<4>(place)? != *b"PK\x03\x04" {
            return None;
        }
        let from = place + 30 + u64::from(s.le16(place + 26)?) + u64::from(s.le16(place + 28)?);
        let whole = length <= 2 * EACH as u64;
        let first = s.upto(from, if whole { length as usize } else { EACH });
        let p = walk(&first);
        if whole {
            judge(d, &p.strings, &p.globals, p.end.is_some());
        } else {
            let last = s.upto(from.checked_add(length)?.checked_sub(EACH as u64)?, EACH);
            let mut strings = p.strings;
            strings.extend(loose(&last));
            judge(d, &strings, &p.globals, false);
        }
        return Some(());
    }
    None
}

// --------------------------------------------------------------------------- ONNX

/// A number of a protocol buffer, and where it ends.
fn varint(s: &mut Source<'_>, mut at: u64) -> Option<(u64, u64)> {
    let mut n = 0u64;
    for shift in (0..64).step_by(7) {
        let [b] = s.exactly::<1>(at)?;
        at += 1;
        n |= u64::from(b & 127) << shift;
        if b < 128 {
            return Some((n, at));
        }
    }
    None
}

pub(super) fn onnx(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    const PRODUCERS: &[(&[u8], &str)] = &[
        (b"pytorch", "pytorch"),
        (b"tf2onnx", "tensorflow"),
        (b"keras2onnx", "tensorflow"),
        (b"skl2onnx", "scikit-learn"),
        (b"onnx-caffe2", "caffe2"),
        (b"paddle", "paddle"),
        (b"PaddlePaddle", "paddle"),
        (b"onnx.quantize", "onnxruntime"),
        (b"onnxruntime.transformers", "onnxruntime"),
        (b"OnnxMLTools", "onnxmltools"),
        (b"CoreMLTools", "coreml"),
    ];
    let mut at = 0u64;
    for _ in 0..64 {
        let (tag, next) = varint(s, at)?;
        let (field, wire) = (tag >> 3, tag & 7);
        at = match wire {
            0 => varint(s, next)?.1,
            1 => next.checked_add(8)?,
            5 => next.checked_add(4)?,
            2 => {
                let (n, from) = varint(s, next)?;
                match field {
                    2 => {
                        let name = s.upto(from, n.min(64) as usize);
                        let known = PRODUCERS.iter().find(|(p, _)| *p == name);
                        d.word("model.library", known.map(|(_, w)| *w));
                    }
                    // the version of the standard operators: `{domain: "", version: n}`
                    8 => {
                        let set = s.upto(from, n.min(64) as usize);
                        match set.as_slice() {
                            [0x10, v] | [0x0a, 0, 0x10, v] if *v < 128 => {
                                d.number("model.opset", u64::from(*v));
                            }
                            _ => {}
                        }
                    }
                    _ => {}
                }
                from.checked_add(n)?
            }
            _ => return None,
        };
        if at >= s.size() {
            break;
        }
    }
    Some(())
}

// --------------------------------------------------------------------------- NumPy

pub(super) fn npy(s: &mut Source<'_>, d: &mut Details) -> Option<()> {
    let head = s.upto(0, 1024);
    let after = |key: &[u8]| find(&head, key).map(|at| &head[at + key.len()..]);
    let kind = after(b"'descr': '")?;
    let kind = &kind[..kind.iter().take(16).position(|c| *c == b'\'')?];
    d.word(
        "array.dtype",
        match kind {
            b"|b1" => Some("bool"),
            b"|u1" => Some("u8"),
            b"|i1" => Some("i8"),
            b"<u2" | b">u2" => Some("u16"),
            b"<i2" | b">i2" => Some("i16"),
            b"<f2" | b">f2" => Some("f16"),
            b"<u4" | b">u4" => Some("u32"),
            b"<i4" | b">i4" => Some("i32"),
            b"<f4" | b">f4" => Some("f32"),
            b"<u8" | b">u8" => Some("u64"),
            b"<i8" | b">i8" => Some("i64"),
            b"<f8" | b">f8" => Some("f64"),
            b"<c8" | b"<c16" => Some("complex"),
            _ => None,
        },
    );
    let shape = after(b"'shape': (")?;
    let shape = &shape[..shape.iter().position(|c| *c == b')')?];
    let mut items = 1u64;
    for n in shape
        .split(|c| *c == b',')
        .map(<[u8]>::trim_ascii)
        .filter(|n| !n.is_empty())
    {
        items = items.checked_mul(std::str::from_utf8(n).ok()?.parse().ok()?)?;
    }
    d.number("array.items", items);
    Some(())
}
