//! Magika's model, run by hand.
//!
//! Google Magika's `standard_v3_3` is small and of fixed shape: the first and the last 1024 bytes
//! go through a table of 257 × 64 numbers, four bytes in a row make one of 512 positions, one
//! convolution of width 5 runs over them, the largest value of each of its 512 outputs is kept, and
//! one matrix turns those into 214 scores. The official crate runs it with a general inference
//! engine (tract) of about a hundred crates and 15 MB of program; this file is the same arithmetic,
//! for this model only. The weights are the official ones, most of them rounded to 16 bits
//! (`magika/NOTICE.md`); how far that moves the scores is in docs/identify.md.
//!
//! The input is any 2048 bytes: there is no parsing here, no length taken from the file, nothing a
//! malformed file could reach. The loops have fixed bounds.

/// Bytes taken from each end of the file.
pub const END: usize = 1024;
/// The model's input: the two ends.
pub const INPUT: usize = 2 * END;
/// Stands for "no byte here" in a file shorter than the input.
pub const PADDING: u16 = 256;
pub const LABELS: usize = 214;

const TOKENS: usize = 257;
const EMBED: usize = 64;
/// Bytes in one position.
const GROUP: usize = 4;
const POSITIONS: usize = INPUT / GROUP;
const CHANNELS: usize = GROUP * EMBED;
const WIDTH: usize = 5;
const FILTERS: usize = 512;
/// Positions the convolution yields.
const OUT: usize = POSITIONS - WIDTH + 1;
const EPSILON: f32 = 1e-6;

/// Filters computed together: two AVX registers, four SSE or NEON ones.
const PANEL: usize = 16;

static WEIGHTS: &[u8] = include_bytes!("../magika/standard_v3_3.bin");

/// The weights, laid out for [`Model::scores`]: about 3 MB while it is kept.
pub struct Model {
    /// The embedding with its bias and activation already applied: one row per byte value.
    embed: Vec<[f32; EMBED]>,
    norm0_scale: Vec<f32>,
    norm0_bias: Vec<f32>,
    /// The convolution, `PANEL` filters side by side: `[panel][offset in the window][filter]`.
    conv: Vec<[f32; PANEL]>,
    conv_bias: Vec<f32>,
    norm1_scale: Vec<f32>,
    norm1_bias: Vec<f32>,
    /// `[filter][label]`
    dense: Vec<[f32; LABELS]>,
    dense_bias: Vec<f32>,
}

/// Reads the weights one tensor after another. The first two, which every byte goes through and
/// where rounding would show, are kept in 32 bits, all others in 16.
struct Reader(&'static [u8]);

impl Reader {
    fn take(&mut self, n: usize) -> Vec<f32> {
        let (head, rest) = self.0.split_at(2 * n);
        self.0 = rest;
        head.as_chunks::<2>()
            .0
            .iter()
            .map(|b| half(u16::from_le_bytes(*b)))
            .collect()
    }

    fn take_whole(&mut self, n: usize) -> Vec<f32> {
        let (head, rest) = self.0.split_at(4 * n);
        self.0 = rest;
        head.as_chunks::<4>()
            .0
            .iter()
            .map(|b| f32::from_le_bytes(*b))
            .collect()
    }

    fn skip(&mut self, n: usize) {
        self.0 = &self.0[2 * n..];
    }
}

/// A 16-bit number (IEEE 754 binary16) as a 32-bit one.
fn half(b: u16) -> f32 {
    let b = u32::from(b);
    let (sign, exponent, fraction) = (b >> 15 << 31, b >> 10 & 31, b & 1023);
    match exponent {
        // too small for the leading one: multiples of 2^-24
        0 => f32::from_bits(sign | (fraction as f32 / 16_777_216.0).to_bits()),
        31 => f32::from_bits(sign | 0x7f80_0000 | fraction << 13),
        _ => f32::from_bits(sign | (exponent + 112) << 23 | fraction << 13),
    }
}

/// The activation: GELU in its tanh form.
fn gelu(x: f32) -> f32 {
    // sqrt(2 / pi)
    const K: f32 = 0.797_884_6;
    0.5 * x * (1.0 + (K * (x + 0.044_715 * x * x * x)).tanh())
}

impl Default for Model {
    fn default() -> Self {
        Self::load()
    }
}

impl Model {
    pub fn load() -> Model {
        let mut r = Reader(WEIGHTS);
        let table = r.take_whole(TOKENS * EMBED);
        let bias = r.take_whole(EMBED);
        r.skip(2); // 0 and 1e-6, the normalisations' constants
        let norm0_scale = r.take(POSITIONS);
        let norm0_bias = r.take(POSITIONS);
        let kernel = r.take(FILTERS * CHANNELS * WIDTH); // [filter][channel][offset]
        let conv_bias = r.take(FILTERS);
        let norm1_scale = r.take(FILTERS);
        let norm1_bias = r.take(FILTERS);
        let dense = r.take(FILTERS * LABELS);
        let dense_bias = r.take(LABELS);

        let embed = table
            .as_chunks::<EMBED>()
            .0
            .iter()
            .map(|row| std::array::from_fn(|i| gelu(row[i] + bias[i])))
            .collect();
        let mut conv = vec![[0.0; PANEL]; FILTERS / PANEL * WIDTH * CHANNELS];
        for (panel, block) in conv
            .as_chunks_mut::<{ WIDTH * CHANNELS }>()
            .0
            .iter_mut()
            .enumerate()
        {
            for (k, row) in block.iter_mut().enumerate() {
                let (offset, channel) = (k / CHANNELS, k % CHANNELS);
                *row = std::array::from_fn(|f| {
                    kernel[((panel * PANEL + f) * CHANNELS + channel) * WIDTH + offset]
                });
            }
        }
        Model {
            embed,
            norm0_scale,
            norm0_bias,
            conv,
            conv_bias,
            norm1_scale,
            norm1_bias,
            dense: dense.as_chunks::<LABELS>().0.to_vec(),
            dense_bias,
        }
    }

    /// The probability of each label.
    pub fn scores(&self, input: &[u16; INPUT]) -> [f32; LABELS] {
        // four bytes make one position; each of its 256 channels is then normalised over the
        // positions, and each position scaled and shifted
        let mut x = vec![0.0f32; POSITIONS * CHANNELS];
        for (out, token) in x.as_chunks_mut::<EMBED>().0.iter_mut().zip(input) {
            out.copy_from_slice(&self.embed[usize::from(*token).min(TOKENS - 1)]);
        }
        let mut mean = [0.0f32; CHANNELS];
        let mut square = [0.0f32; CHANNELS];
        for row in x.as_chunks::<CHANNELS>().0 {
            for c in 0..CHANNELS {
                mean[c] += row[c];
                square[c] += row[c] * row[c];
            }
        }
        let mut factor = [0.0f32; CHANNELS];
        for c in 0..CHANNELS {
            mean[c] /= POSITIONS as f32;
            let variance = (square[c] / POSITIONS as f32 - mean[c] * mean[c]).max(0.0);
            factor[c] = 1.0 / (variance + EPSILON).sqrt();
        }
        for (p, row) in x.as_chunks_mut::<CHANNELS>().0.iter_mut().enumerate() {
            for c in 0..CHANNELS {
                row[c] = (row[c] - mean[c]) * factor[c] * self.norm0_scale[p] + self.norm0_bias[p];
            }
        }

        let mut kept = self.convolve(&x);

        let n = FILTERS as f32;
        let mean = kept.iter().sum::<f32>() / n;
        let square = kept.iter().map(|v| v * v).sum::<f32>() / n;
        let factor = 1.0 / ((square - mean * mean).max(0.0) + EPSILON).sqrt();
        for (f, v) in kept.iter_mut().enumerate() {
            *v = (*v - mean) * factor * self.norm1_scale[f] + self.norm1_bias[f];
        }

        let mut out: [f32; LABELS] = std::array::from_fn(|l| self.dense_bias[l]);
        for (v, row) in kept.iter().zip(&self.dense) {
            for l in 0..LABELS {
                out[l] += v * row[l];
            }
        }
        let top = out.iter().copied().fold(f32::NEG_INFINITY, f32::max);
        for v in &mut out {
            *v = (*v - top).exp();
        }
        let sum: f32 = out.iter().sum();
        for v in &mut out {
            *v /= sum;
        }
        out
    }

    /// Each filter's largest activation over the positions.
    fn convolve(&self, x: &[f32]) -> [f32; FILTERS] {
        #[cfg(target_arch = "x86_64")]
        {
            if std::arch::is_x86_feature_detected!("avx2")
                && std::arch::is_x86_feature_detected!("fma")
            {
                // SAFETY: the processor has both features, checked just above
                return unsafe { self.convolve_avx2(x) };
            }
            // sixteen registers of four numbers
            self.convolve_with::<false, 3>(x)
        }
        #[cfg(not(target_arch = "x86_64"))]
        self.convolve_with::<{ cfg!(target_arch = "aarch64") }, 6>(x)
    }

    #[cfg(target_arch = "x86_64")]
    #[target_feature(enable = "avx2,fma")]
    fn convolve_avx2(&self, x: &[f32]) -> [f32; FILTERS] {
        self.convolve_with::<true, 6>(x)
    }

    /// `ROWS` positions at a time, `PANEL` filters at a time, one of the window's five parts at a
    /// time (so that both sides stay in the nearest cache).
    #[inline(always)]
    fn convolve_with<const FMA: bool, const ROWS: usize>(&self, x: &[f32]) -> [f32; FILTERS] {
        let mut kept = [0.0f32; FILTERS];
        let mut sums = vec![[0.0f32; PANEL]; OUT];
        for (panel, block) in self
            .conv
            .as_chunks::<{ WIDTH * CHANNELS }>()
            .0
            .iter()
            .enumerate()
        {
            let first = panel * PANEL;
            let bias: [f32; PANEL] = std::array::from_fn(|f| self.conv_bias[first + f]);
            sums.fill(bias);
            for (offset, part) in block.as_chunks::<CHANNELS>().0.iter().enumerate() {
                let window = &x[offset * CHANNELS..];
                let mut at = 0;
                while at + ROWS <= OUT {
                    tile::<FMA, ROWS>(window, part, &mut sums, at);
                    at += ROWS;
                }
                while at < OUT {
                    tile::<FMA, 1>(window, part, &mut sums, at);
                    at += 1;
                }
            }
            // The activation grows with its input above zero and is negative below: the largest
            // activation is that of the largest sum, or, when all are negative, of one of the ends.
            let mut low = sums[0];
            let mut high = sums[0];
            for row in &sums {
                for f in 0..PANEL {
                    low[f] = low[f].min(row[f]);
                    high[f] = high[f].max(row[f]);
                }
            }
            for f in 0..PANEL {
                kept[first + f] = if high[f] >= 0.0 {
                    gelu(high[f])
                } else {
                    gelu(high[f]).max(gelu(low[f]))
                };
            }
        }
        kept
    }
}

/// `sums[at..at + ROWS] += window[at..at + ROWS] × part`
#[inline(always)]
fn tile<const FMA: bool, const ROWS: usize>(
    window: &[f32],
    part: &[[f32; PANEL]; CHANNELS],
    sums: &mut [[f32; PANEL]],
    at: usize,
) {
    let (rows, _) = window[at * CHANNELS..].as_chunks::<CHANNELS>();
    let rows: &[[f32; CHANNELS]; ROWS] = rows[..ROWS].try_into().expect("ROWS rows");
    let sums: &mut [[f32; PANEL]; ROWS] = (&mut sums[at..at + ROWS]).try_into().expect("ROWS rows");
    let mut acc = *sums;
    for (k, weights) in part.iter().enumerate() {
        for r in 0..ROWS {
            let v = rows[r][k];
            for f in 0..PANEL {
                acc[r][f] = if FMA {
                    v.mul_add(weights[f], acc[r][f])
                } else {
                    acc[r][f] + v * weights[f]
                };
            }
        }
    }
    *sums = acc;
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The build of the loop for this processor and the plain one agree.
    #[test]
    fn plain_loop_agrees() {
        let model = Model::load();
        let input: [u16; INPUT] = std::array::from_fn(|i| ((i * i / 3 + i) % 257) as u16);
        let mut x = vec![0.0; POSITIONS * CHANNELS];
        for (out, token) in x.as_chunks_mut::<EMBED>().0.iter_mut().zip(&input) {
            out.copy_from_slice(&model.embed[usize::from(*token)]);
        }
        let (a, b) = (model.convolve(&x), model.convolve_with::<false, 3>(&x));
        for (a, b) in a.iter().zip(&b) {
            assert!((a - b).abs() < 1e-3, "{a} {b}");
        }
    }

    #[test]
    fn sixteen_bit_numbers() {
        for (bits, value) in [
            (0x3c00, 1.0),
            (0xc000, -2.0),
            (0x3555, 0.333_251_95),
            (0x0001, 5.960_464_5e-8),
            (0x7bff, 65504.0),
            (0x0000, 0.0),
            (0xfc00, f32::NEG_INFINITY),
        ] {
            assert_eq!(half(bits), value);
        }
    }
}
