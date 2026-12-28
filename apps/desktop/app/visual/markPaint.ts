// The colours of the marks (marks.ts) on the blocks they are on: a block with a colour of its own in
// that colour, brighter and stronger, for what a colour means must still be read; a grey one (a
// folder) in the accent. The light marks have bands in the colour that was asked for.
//
// A label stays readable: the cover and the bands are worked out for each fill with its text
// (`coverOf`, `bandOn`), so that no contrast falls below `READABLE` and `ON_BANDS` by them.

import { accentHex, palette, themeName } from "@/lib/theme";
import { fillOf, labelColors, type RGBA, rgba } from "@/treemap/paint";

import { center } from "./colors";
import { fillFor } from "./flame/paint";
import { Kind } from "./frame";
import type { Tint } from "./lit";
import { BAND } from "./markLayer";
import { fromLch, toLch } from "./oklch";
import { rowPlace } from "./places";
import type { Hit, PaintSettings, RectFrame, VisualFrame } from "./types";

// ------------------------------------------------------------------ the colour on a block

/** What a row is painted with, and the colours of its label. */
export interface Skin {
  bg: RGBA;
  ink: string;
  sub: string;
}

/** A row's fill and label colours, as its component paints them. */
export function skinOf(f: VisualFrame, row: Hit, s: PaintSettings): Skin {
  const T = palette().treemap;
  if (row < 0) return { bg: center().bg, ink: center().text, sub: center().sub };
  const kind = f.kind[row]!;
  const nested = f.layout === "drawlist.v1";
  if (nested && kind === Kind.FOLDER) {
    const l = (T.level as Record<string, { headerBg: string; headerText: string; headerSub: string }>)[String(Math.min(f.depth[row]!, 4) - 1)]!;
    return { bg: rgba(l.headerBg), ink: l.headerText, sub: l.headerSub };
  }
  const diff = s.diffTiers && f.delta ? s.diffTiers : undefined;
  const S = kind === Kind.FREE ? T.free : kind === Kind.UNKNOWN ? T.unknown : kind === Kind.PENDING || (!diff && rowPlace(kind, f.flags[row]!)?.hollow) ? T.pending : null;
  if (S) return { bg: rgba(S.stripeA), ink: S.text, sub: S.sub };
  const bg = nested ? fillOf(f as RectFrame, row, s.colorMode, s.classIds, diff, s.classColors) : fillFor(f as RectFrame, row, s);
  const [ink, sub] = labelColors(bg);
  return { bg, ink, sub };
}

/** `top` over an opaque `under`. */
export const blend = (top: RGBA, alpha: number, under: RGBA): RGBA => [0, 1, 2].map((i) => top[i]! * alpha + under[i]! * (1 - alpha)).concat(1) as unknown as RGBA;

const luminance = (c: RGBA): number => {
  const ch = (x: number) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
  return 0.2126 * ch(c[0]) + 0.7152 * ch(c[1]) + 0.0722 * ch(c[2]);
};
/** Contrast of a text colour (it may be translucent) on an opaque ground. */
export function contrastOn(text: string, bg: RGBA): number {
  const c = rgba(text);
  const [a, b] = [luminance(blend(c, c[3], bg)), luminance(bg)].sort((x, y) => y - x) as [number, number];
  return (a + 0.05) / (b + 0.05);
}

/** What a name and a size keep under the cover, unless the block gave them less without it… */
export const READABLE = { ink: 6.5, sub: 5 };
/** …and where a band crosses them. */
export const ON_BANDS = { ink: 5, sub: 4.5 };
const apart = (a: RGBA, b: RGBA): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** How much of a block's own paint the cover hides: its texture (the dots of small items, stripes)
 *  still shows. */
export const COVER = 0.75;
/** A fill with less chroma than this has no colour of its own: a folder, 「其他」. */
const GREY = 0.045;
const BLACK: RGBA = [0, 0, 0, 1];
const WHITE: RGBA = [1, 1, 1, 1];

const darkText = (s: Skin): boolean => luminance(rgba(s.ink)) < luminance(s.bg);
const readable = (s: Skin, bg: RGBA, least: { ink: number; sub: number }, before: RGBA): boolean =>
  (["ink", "sub"] as const).every((k) => contrastOn(s[k], bg) >= Math.min(least[k], contrastOn(s[k], before)) - 1e-6);

/** The accent as a soft light: what is grey takes its hue. */
function softLight(bg: RGBA, light: RGBA): RGBA {
  const ch = (b: number, s: number) => {
    const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);
    return s <= 0.5 ? b - (1 - 2 * s) * b * (1 - b) : b + (2 * s - 1) * (d - b);
  };
  return [ch(bg[0], light[0]), ch(bg[1], light[1]), ch(bg[2], light[2]), 1];
}

/** What a block is to look like when it is lit, `t` of the way (0–1). */
function litOf(s: Skin, accent: RGBA, t: number): RGBA {
  const [L, C, h] = toLch(s.bg);
  if (C < GREY) return blend(softLight(s.bg, accent), t, s.bg);
  // (on the light theme's white a paler colour would stand out less)
  return themeName() === "dark" ? fromLch([L + (darkText(s) ? 0.04 : 0.08) * t, C * (1 + 0.18 * t), h]) : fromLch([L, C * (1 + 0.06 * t), h]);
}

export interface Cover {
  /** laid on at COVER */
  over: RGBA;
  /** what the block comes to with it */
  both: RGBA;
}

const known = new Map<string, unknown>();
function once<T>(key: string, make: () => T): T {
  if (known.size > 2000) known.clear();
  if (!known.has(key)) known.set(key, make());
  return known.get(key) as T;
}
const keyOf = (s: Skin, color: string) => `${themeName()} ${color} ${s.bg} ${s.ink} ${s.sub}`;

/** The cover of a block: as far lit as its label allows. */
export const coverOf = (s: Skin, accent: string): Cover =>
  once(keyOf(s, accent), () => {
    for (let t = 20; ; t--) {
      const to = litOf(s, rgba(accent), t / 20);
      const over = [0, 1, 2].map((i) => Math.max(0, Math.min(1, (to[i]! - (1 - COVER) * s.bg[i]!) / COVER))).concat(1) as unknown as RGBA;
      const both = blend(over, COVER, s.bg);
      if (t === 0 || readable(s, both, READABLE, s.bg)) return { over, both };
    }
  });

/** They can be seen from this much on (0 … √3). */
const SEEN = 0.09;

/** The bands' colour on a covered block: on a grey one `color` itself; on one with a colour of its
 *  own hardly more than a light of it (a shade, under white text), for two colours mixed are mud. */
export const bandOn = (s: Skin, both: RGBA, color: string): RGBA =>
  once(`band ${keyOf(s, color)} ${both}`, () => {
    const far = darkText(s) ? WHITE : BLACK;
    const from = toLch(s.bg)[1] < GREY ? 0 : 0.6;
    let best = both;
    for (let alpha = BAND; alpha > 0.08; alpha -= 0.05)
      for (let k = from; k <= 1.001; k += 0.1) {
        const c = blend(far, k, rgba(color));
        const on = blend(c, alpha, both);
        if (!readable(s, on, ON_BANDS, both)) continue;
        // laid on at BAND it comes to the same as `c` at `alpha`
        if (apart(on, best) > apart(both, best)) best = blend(c, alpha / BAND, both);
        if (apart(on, both) >= SEEN) return blend(c, alpha / BAND, both);
      }
    return best;
  });

/** The colour of the light marks' bands: the one asked for (`#rrggbb`), else the accent. */
export const bandColor = (asked?: string): string => (/^#[0-9a-f]{6}$/i.test(asked ?? "") ? asked! : accentHex());

/** A block that something is in: so much of the cover is on the rest of it, and so much of the veil
 *  is taken off that rest. */
export const REST = 0.2;
export const CLEAR = 0.55;

/** The colours on the rows of this frame, for lit.ts; `bands`: the colour of the light marks' bands. */
export const tintsOf = (f: VisualFrame, s: PaintSettings, bands?: string) => {
  const accent = accentHex();
  const veil = rgba(palette().treemap.pointed.veilLight);
  return (row: Hit): Tint => {
    const skin = skinOf(f, row, s);
    const { over, both } = coverOf(skin, accent);
    return { both, rest: blend(veil, veil[3] * (1 - CLEAR), blend(over, REST, skin.bg)), band: bands ? bandOn(skin, both, bands) : null };
  };
};
