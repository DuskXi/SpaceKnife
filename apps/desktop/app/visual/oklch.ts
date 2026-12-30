// Colours as lightness, chroma and hue (OKLCH), for changes that must leave the hue alone.

import type { RGBA } from "@/treemap/paint";

/** Lightness 0–1, chroma (about 0–0.35), hue in radians. */
export type Lch = readonly [number, number, number];

const linear = (x: number): number => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
const gamma = (x: number): number => (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055);

export function toLch(c: RGBA): Lch {
  const [r, g, b] = [linear(c[0]), linear(c[1]), linear(c[2])];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const x = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const y = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, Math.hypot(x, y), Math.atan2(y, x)];
}

/** Back to the screen's colours; with less chroma where it has no such colour. */
export function fromLch([L, C, h]: Lch): RGBA {
  for (let c = C; ; c = c > 0.004 ? c - 0.004 : 0) {
    const [x, y] = [c * Math.cos(h), c * Math.sin(h)];
    const l = (L + 0.3963377774 * x + 0.2158037573 * y) ** 3;
    const m = (L - 0.1055613458 * x - 0.0638541728 * y) ** 3;
    const s = (L - 0.0894841775 * x - 1.291485548 * y) ** 3;
    const rgb = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
    if (c > 0 && rgb.some((v) => v < -0.002 || v > 1.002)) continue;
    const [r, g, b] = rgb.map((v) => gamma(Math.max(0, Math.min(1, v)))) as [number, number, number];
    return [r, g, b, 1];
  }
}
