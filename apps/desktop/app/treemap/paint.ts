// Turns a draw frame into GPU instances (shapes) and canvas labels, following the carbon theme
// (docs/UI-SPEC.md T section: colours, geometry, label rules, layering) in the colours of the theme
// on screen (lib/theme.ts palette(), read at each paint).

import { themes } from "@design/tokens";

import { badgeRoom, type ChangeBadge, changeText, diffColor, isMoved, moveColor, rowBadge, type Tiers } from "@/lib/diff";
import { FONT_MONO, FONT_UI } from "@/lib/fonts";
import { t } from "@/lib/i18n";
import type { PlaceTone } from "@/lib/places";
import { hexOfRgb, tintOf } from "@/lib/classShades";
import { palette } from "@/lib/theme";
import { branchFill } from "@/visual/colors";
import { BADGE_H, badgeInBlock, MINI } from "@/visual/changeBadge";
import { type AlsoText, alsoText, BAR, barColor, DEPTH, type GlowBox, glowOf, type KnownRow, LINE, LINE_ALPHA, REACH, SHED, shedRoom, strength } from "@/visual/known";
import { foldedClass } from "@/visual/kinds";
import { ICON_ROOM, ICON_SIZE, type LabelIcon, placeColor, rowPlace } from "@/visual/places";

import { Flag, Kind, Label, type DrawFrame } from "./frame";

export type ColorMode = "class" | "flat" | "time" | "branch";

/** Floats per instance; see the vertex shader in gl.ts for the meaning of each slot. */
export const STRIDE = 24;
/** GLOW: the light on a known place (visual/known.ts). */
export const Pattern = { NONE: 0, STRIPES_135: 1, STRIPES_45: 2, DOTS: 3, SHADOW: 4, GLOW: 5 } as const;


export type RGBA = [number, number, number, number];
type Level = { bg: string; border: string; headerBg: string; headerText: string; headerSub: string };

const cache = new Map<string, RGBA>();
export function rgba(hex: string, alpha = 1): RGBA {
  const k = hex + alpha;
  let c = cache.get(k);
  if (!c) {
    const h = hex.replace("#", "");
    const a = h.length >= 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
    c = [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255, a * alpha];
    cache.set(k, c);
  }
  return c;
}

function luminance([r, g, b]: RGBA): number {
  const f = (x: number) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
const contrast = (a: RGBA, b: RGBA) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
};
/** UI-TM-19: white or near-black text, whichever contrasts more with the fill. */
export function labelColors(fill: RGBA): [string, string] {
  const T = palette().treemap;
  return contrast(fill, rgba(T.label.light)) >= contrast(fill, rgba(T.label.dark))
    ? [T.label.light, T.label.lightSub]
    : [T.label.dark, T.label.darkSub];
}

/** The edge of a solid row that is not (only) on this computer: its tone in whichever theme's shade
 * stands out more on the fill (a dark blue edge would drown in a dark blue bar). */
export function placeEdge(tone: PlaceTone, fill: RGBA): RGBA {
  const [light, dark] = [rgba(themes.dark.color.place[tone]), rgba(themes.light.color.place[tone])];
  return contrast(fill, light) >= contrast(fill, dark) ? light : dark;
}

export interface TextItem {
  x: number;
  y: number;
  text: string;
  font: string;
  color: string;
  maxWidth: number;
  /** in front of the text (visual/places.ts): `x`, `maxWidth` already leave room for it */
  icon?: { icon: LabelIcon; size: number; color: string; dx: number; dy: number };
  /** in front of all of it, likewise: the short bar on a known place (visual/known.ts) */
  bar?: { color: string; dx: number; dy: number; w: number; h: number };
  /** cut to fewer letters than this it is left out: one or two of them name nothing, and are one more
   * thing to look at (「一类一色」) */
  least?: number;
  /** a header: the size goes right after the name */
  sub?: { text: string; font: string; color: string };
  /** after these, where there is room for all of it: what a known place is */
  also?: AlsoText;
  alpha: number;
  /** the row it is on (HIT_ROOT: the zoom root's) */
  row?: number;
}

export interface TagItem {
  x: number;
  y: number;
  tag: number;
  alpha: number;
  /** compare views: a 「新增」 (solid), 「已删除」 (outline), 「搬走」 or 「搬来」 badge instead of a tag
   * marker (UI-W6-16, UI-W6-44) */
  badge?: ChangeBadge;
  /** no room for its words (visual/changeBadge.ts): a small mark */
  mini?: boolean;
  /** `x` is the badge's right edge */
  right?: boolean;
  row?: number;
}

export interface PaintOptions {
  dpr: number;
  colorMode: ColorMode;
  classIds: string[];
  /** hex colour per class index (W7 文件类别: user colours); the theme's by id when missing */
  classColors?: string[];
  hovered: number;
  scanning: boolean;
  formatSize: (bytes: number) => string;
  formatInt: (n: number) => string;
  /** ancestors lit around the hovered / selected block (W7 外观 · 高亮光晕层数); all when omitted */
  haloLevels?: number;
  /** white inset on the hovered block (W7 外观 · 悬停高亮), default on */
  hoverHighlight?: boolean;
  /** drop shadow under the selection (W7 外观 · 选中投影), default on */
  selectionShadow?: boolean;
  /** 「元素字号」: label fonts and the folder header grow with it (the backend lays out to match), 1 = 100 % */
  fontScale?: number;
  /** 「层级对比」: how far deeper folders' tones move from the top level's, 1 = the design */
  levelContrast?: number;
  /** 「边框对比」: strength of block borders, 1 = the design */
  borderContrast?: number;
  /** compare views (W6): colour by change tier, labels show the signed change */
  diff?: { tiers: Tiers; formatDelta: (bytes: number) => string };
}

/** ``a`` moved toward ``b`` by ``t`` (t > 1 goes past ``b``), channels clamped. */
function mix(a: RGBA, b: RGBA, t: number): RGBA {
  const c = (i: number) => Math.min(1, Math.max(0, a[i]! + (b[i]! - a[i]!) * t));
  return [c(0), c(1), c(2), c(3)];
}

/** A label moved right to leave room for an icon in front of it, `scale` px per CSS px of text. */
export function withIcon(item: TextItem, icon: LabelIcon | null, color: string, scale: number): TextItem {
  if (!icon || item.maxWidth <= (ICON_ROOM + 6) * scale) return item;
  const room = ICON_ROOM * scale;
  const size = ICON_SIZE * scale;
  // centred on the letters: their middle lies a third of the font size above the baseline
  const px = parseFloat(item.font.split(" ")[1] ?? "11");
  return { ...item, x: item.x + room, maxWidth: item.maxWidth - room, icon: { icon, size, color, dx: -room, dy: -0.36 * px - size / 2 } };
}

/** A label (with its icon) moved right to leave room for the short bar on a known place. */
export function withBar(item: TextItem, color: string | undefined, scale: number): TextItem {
  if (!color || item.maxWidth <= (BAR.room + 6) * scale) return item;
  const [room, w, h] = [BAR.room * scale, BAR.w * scale, BAR.h * scale];
  const px = parseFloat(item.font.split(" ")[1] ?? "11");
  const before = item.icon ? item.icon.dx : 0;
  return { ...item, x: item.x + room, maxWidth: item.maxWidth - room, bar: { color, dx: before - room, dy: -0.36 * px - h / 2, w, h } };
}

export interface Painted {
  instances: Float32Array;
  count: number;
  texts: TextItem[];
  tags: TagItem[];
}

class Builder {
  data: Float32Array;
  n = 0;
  constructor(capacity: number, reuse?: Float32Array) {
    const want = Math.max(64, capacity) * STRIDE;
    this.data = reuse && reuse.length >= want ? reuse : new Float32Array(want);
  }
  push(
    x: number,
    y: number,
    w: number,
    h: number,
    fill: RGBA,
    opts: {
      border?: RGBA;
      borderWidth?: number;
      pattern?: number;
      patternColor?: RGBA;
      patternSize?: number;
      radius?: number;
      topOnly?: boolean;
      dashed?: boolean;
      alpha?: number;
      /** Pattern.GLOW: where its line is, px from the top, and whether the place is new here */
      line?: number;
      fresh?: boolean;
    } = {},
  ): void {
    if (this.n * STRIDE >= this.data.length) {
      const next = new Float32Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    const d = this.data;
    const o = this.n++ * STRIDE;
    d[o] = x;
    d[o + 1] = y;
    d[o + 2] = w;
    d[o + 3] = h;
    d.set(fill, o + 4);
    d.set(opts.border ?? [0, 0, 0, 0], o + 8);
    d.set(opts.patternColor ?? [0, 0, 0, 0], o + 12);
    d[o + 16] = opts.radius ?? 0;
    d[o + 17] = opts.topOnly ? 1 : 0;
    d[o + 18] = opts.borderWidth ?? 0;
    d[o + 19] = opts.pattern ?? Pattern.NONE;
    d[o + 20] = opts.patternSize ?? 0;
    d[o + 21] = opts.line ?? (opts.dashed ? 1 : 0);
    d[o + 22] = opts.alpha ?? 1;
    d[o + 23] = opts.fresh ? 1 : 0;
  }
}

const NONE: RGBA = [0, 0, 0, 0];

/** The corner radius (CSS px) a block of `kind` is drawn with: files and aggregates the file
 * radius, folders, collapsed folders and free / unknown / pending space the folder radius. */
export function blockRadius(kind: number, g: { fileRadius: number; folderRadius: number }): number {
  return kind === Kind.FILE || kind === Kind.SMALL || kind === Kind.MORE ? g.fileRadius : g.folderRadius;
}

/** Fill of a block that is not an open folder. 「顶层分支」 needs the frame's branch and depth columns
 * (a frame without them is neutral). */
export function fillOf(
  f: Pick<DrawFrame, "kind" | "cls" | "tone" | "delta"> & Partial<Pick<DrawFrame, "branch" | "depth" | "dstat" | "size" | "shades" | "kinds">>,
  i: number,
  mode: ColorMode,
  classIds: string[],
  tiers?: Tiers,
  classColors?: string[],
): RGBA {
  const T = palette().treemap;
  const kind = f.kind[i]!;
  if (tiers && f.delta) {
    const d = Number(f.delta[i]);
    if (isMoved(f.dstat?.[i])) return rgba(moveColor(Number(f.size?.[i] ?? d), tiers));
    return d === 0 ? rgba(T.collapsed) : rgba(diffColor(d, tiers));
  }
  // files, collapsed folders and aggregates take their branch's hue at their depth's tier
  if (mode === "branch") return branchFill(f.branch?.[i] ?? 0, f.depth?.[i] ?? 1);
  const shaded = mode === "class" ? f.shades?.fill(i, rgba(T.collapsed)) : null;
  if (shaded) return shaded;
  if (kind === Kind.COLLAPSED || kind === Kind.MORE) return (mode === "class" && foldedTint(f, i, rgba(T.collapsed), classIds, classColors)) || rgba(T.collapsed);
  if (mode === "flat") return rgba(T.flat.file);
  if (mode === "time" && (kind === Kind.FILE || kind === Kind.SMALL)) {
    return rgba((T.time as Record<string, string>)[String(f.tone[i])] ?? T.time[4]);
  }
  return rgba(classHex(f.cls[i]!, classIds, classColors));
}

const classHex = (cls: number, ids: string[], own?: string[]): string => {
  const T = palette().treemap.class as Record<string, string>;
  return own?.[cls] || (T[ids[cls] ?? "other"] ?? T.other!);
};

/** 「粗」: a folded folder nearly all of one class, over the grey it would have; null: of none, or the
 * finer levels have its colour (`shades`). */
export function foldedTint(f: Pick<DrawFrame, "kind"> & Partial<Pick<DrawFrame, "shades" | "kinds">>, i: number, ground: RGBA, classIds: string[], classColors?: string[]): RGBA | null {
  const cls = f.shades ? -1 : foldedClass(f, i);
  return cls < 0 ? null : rgba(tintOf(hexOfRgb(ground), classHex(cls, classIds, classColors)));
}

/** The stripes over what moved in a comparison (UI-W6-44): dark ones where the label is light, light
 * ones where it is dark. Colour alone does not tell the three kinds of change apart for everyone. */
export function fillStripes(fill: RGBA, dpr: number): { pattern: number; patternColor: RGBA; patternSize: number } {
  const S = palette().treemap.diff.stripe;
  const [r, g, b, a] = rgba(luminance(fill) > 0.18 ? S.onLight : S.onDark);
  // the shaders put a stripe in the place of the fill, not over it
  const on = (c: number, under: number) => c * a + under * (1 - a);
  return { pattern: Pattern.STRIPES_45, patternColor: [on(r, fill[0]), on(g, fill[1]), on(b, fill[2]), fill[3]], patternSize: 7 * dpr };
}

/** The height of an open folder's header, px. */
const headerHeight = (o: PaintOptions): number => Math.round(palette().treemap.geometry.headerHeight * (o.fontScale ?? 1) * o.dpr);

/** An open folder's ground or header (`part`: how much of what a ground takes), with some of its
 * class's colour where it is of one (「一类一色」). */
const tinged = (f: DrawFrame, i: number, o: PaintOptions, c: RGBA, part = 1): RGBA => (o.colorMode === "class" && f.shades?.one?.ground(i, c, part)) || c;
/** An open folder's own ground. */
export function levelGround(f: DrawFrame, i: number, o: PaintOptions): RGBA {
  const level = (k: number) => rgba((palette().treemap.level as unknown as Record<string, Level>)[String(k)]!.bg);
  return tinged(f, i, o, mix(level(0), level(Math.min(f.depth[i]!, 4) - 1), o.levelContrast ?? 1));
}
/** Its header's; `lit`: a block in it is hovered or selected. */
export function headerGround(f: DrawFrame, i: number, o: PaintOptions, lit: boolean): RGBA {
  const T = palette().treemap;
  return lit ? rgba(T.halo.bg) : tinged(f, i, o, rgba((T.level as unknown as Record<string, Level>)[String(Math.min(f.depth[i]!, 4) - 1)]!.headerBg), 0.8);
}

/** An open folder's header: the band, inside the folder's border. */
export function headerBand(f: DrawFrame, i: number, o: PaintOptions): { x: number; y: number; w: number; h: number; radius: number } {
  const bw = Math.max(1, Math.round(o.dpr));
  return { x: f.x[i]! + bw, y: f.y[i]! + bw, w: f.w[i]! - 2 * bw, h: headerHeight(o), radius: (palette().treemap.geometry.folderRadius - 1) * o.dpr };
}

/** The name, the size and the marks in an open folder's header; `lit`: a block in it is hovered or
 *  selected. */
export function headerLabel(f: DrawFrame, i: number, o: PaintOptions, lit: boolean): { text: TextItem; tags: TagItem[] } {
  const T = palette().treemap;
  const dpr = o.dpr;
  const bw = Math.max(1, Math.round(dpr));
  const fsc = o.fontScale ?? 1;
  const headerH = headerHeight(o);
  const [x, y, w] = [f.x[i]!, f.y[i]!, f.w[i]!];
  const flags = f.flags[i]!;
  const place = rowPlace(f.kind[i]!, flags);
  const lvl = (T.level as unknown as Record<string, Level>)[String(Math.min(f.depth[i]!, 4) - 1)]!;
  const size = Number(f.size[i]);
  const alpha = flags & Flag.DIM ? 0.45 : 1;
  const tags: TagItem[] = [];
  // a folder that moved as a whole says so in its header (UI-W6-44)
  const mark = o.diff && isMoved(f.dstat?.[i]) ? rowBadge(f.dstat, i, f.parent[i]!) : null;
  const mini = !!mark && w < (badgeRoom(mark) + 70) * dpr;
  const room = !mark || w < 70 * dpr ? 0 : mini ? MINI + 4 : badgeRoom(mark);
  const tagRoom = f.tag[i] ? 22 * dpr : 5 * dpr;
  const right = tagRoom + room * dpr;
  if (mark && room) tags.push({ x: x + w - tagRoom, y: y + bw + (headerH - (mini ? MINI : BADGE_H) * dpr) / 2, tag: 0, alpha, badge: mark, right: true, row: i, ...(mini ? { mini } : {}) });
  const title: TextItem = {
    x: x + 6 * dpr,
    y: y + bw + 13 * dpr,
    text: f.names[i]!,
    font: `${flags & Flag.FOLDER_HIT ? 700 : 600} ${11 * fsc * dpr}px ${FONT_UI}`,
    color: lit ? T.halo.text : lvl.headerText,
    maxWidth: w - 6 * dpr - right,
    sub: {
      text: o.diff && f.delta ? changeText(Number(f.delta[i]), size, f.dstat?.[i], o.diff.formatDelta, o.formatSize) : o.formatSize(size),
      font: `400 ${10.5 * fsc * dpr}px ${FONT_MONO}`,
      color: lit ? T.halo.sub : lvl.headerSub,
    },
    alpha,
    row: i,
  };
  const at = knownAt(f, i, o);
  const ground = headerGround(f, i, o, lit);
  if (at?.part === "whole") title.also = alsoText(at.name, `500 ${10.5 * fsc * dpr}px ${FONT_UI}`, ground, title.color, at.mark);
  if (f.tag[i] && w >= 22 * dpr) tags.push({ x: x + w - 18 * dpr, y: y + 2 * dpr, tag: f.tag[i]!, alpha, row: i });
  const text = place ? withIcon(title, place.icon, placeColor(place.tone), fsc * dpr) : title;
  return { text: withBar(text, barColor(at, ground, title.color), fsc * dpr), tags };
}

/** What a folder is, when it is one the program knows and is pointed out here (UI-VZ-36). */
const knownAt = (f: DrawFrame, i: number, o: PaintOptions): KnownRow | undefined => (o.diff || f.flags[i]! & Flag.DIM ? undefined : f.known?.get(i));

/** The light on a known open folder: along its header's lower edge. As headerLabel, for the picture
 *  and for the header that is lit while something in the folder is hovered (visual/treemap/hover.ts). */
export function headerLight(f: DrawFrame, i: number, o: PaintOptions, lit: boolean): GlowBox | null {
  const at = knownAt(f, i, o);
  if (!at || at.mark) return null;
  const T = palette().treemap;
  const { dpr } = o;
  const band = headerBand(f, i, o);
  const lvl = (T.level as unknown as Record<string, Level>)[String(Math.min(f.depth[i]!, 4) - 1)]!;
  const away = (band.h - LINE * dpr) / dpr - 9 * (o.fontScale ?? 1); // the letters' middle to the line
  const inks = lit ? [T.halo.text, T.halo.sub] : [lvl.headerText, lvl.headerSub];
  const texts = inks.map((ink, k) => ({ ink, x: k ? 40 : 6, away }));
  const s = strength(at);
  const up = shedRoom(headerGround(f, i, o, lit), texts, REACH[at.part], band.h / dpr, SHED.header * s);
  return { ...band, h: f.h[i]! - 2 * (band.y - f.y[i]!), line: band.h - (LINE / 2) * dpr, lit: LINE_ALPHA * s, up, down: SHED.below * s, deep: DEPTH.below * dpr };
}

/** The instances and labels of a frame. `reuse`: the `instances` of the previous paint, filled again
 * when it is large enough (its contents are uploaded at once, so nothing else holds on to them). */
export function paint(f: DrawFrame, o: PaintOptions, reuse?: Float32Array): Painted {
  const P = palette();
  const T = P.treemap;
  const dpr = o.dpr;
  const b = new Builder(f.count * 2 + 8 + (f.known?.size ?? 0), reuse);
  const texts: TextItem[] = [];
  const tags: TagItem[] = [];
  const bw = Math.max(1, Math.round(dpr));
  const fsc = o.fontScale ?? 1;
  const headerH = Math.round(T.geometry.headerHeight * fsc * dpr);
  const levels4 = [0, 1, 2, 3].map((k) => (T.level as unknown as Record<string, Level>)[String(k)]!);
  const base = rgba(levels4[0]!.bg);
  const lc = o.levelContrast ?? 1;
  const levelBg = levels4.map((l) => mix(base, rgba(l.bg), lc));
  // 「一类一色」: what is in a folder of one class belongs together
  const one = o.colorMode === "class" ? (f.shades?.one ?? null) : null;
  const bcon = o.borderContrast ?? 1;
  const border = (hex: string) => {
    const c = rgba(hex);
    return [c[0], c[1], c[2], Math.min(1, c[3] * bcon)] as RGBA;
  };
  // ancestors of the hovered and of the selected block get the halo header (UI-TM-29), up to haloLevels
  const levels = o.haloLevels ?? Infinity;
  const halo = new Set<number>();
  const light = (row: number) => {
    let n = 0;
    for (let p = f.parent[row]!; p >= 0 && n < levels; p = f.parent[p]!, n++) halo.add(p);
  };
  if (o.hovered >= 0) light(o.hovered);
  if (levels !== Infinity) {
    const sel = f.flags.findIndex((fl) => (fl & Flag.SELECTED) !== 0);
    if (sel >= 0) light(sel);
  }
  let selected = -1;
  const lights: [GlowBox, KnownRow][] = [];

  for (let i = 0; i < f.count; i++) {
    const kind = f.kind[i]!;
    const x = f.x[i]!;
    const y = f.y[i]!;
    const w = f.w[i]!;
    const h = f.h[i]!;
    const flags = f.flags[i]!;
    if (flags & Flag.SELECTED) selected = i;
    const dim = (flags & Flag.DIM) !== 0;
    const size = Number(f.size[i]);
    const name = f.names[i]!;
    const lbl = f.label[i]!;
    const place = rowPlace(kind, flags);

    if (kind === Kind.FOLDER) {
      const li = Math.min(f.depth[i]!, 4) - 1;
      const lvl = levels4[li]!;
      const alpha = dim ? 0.45 : 1;
      b.push(x, y, w, h, one ? one.ground(i, levelBg[li]!) : levelBg[li]!, {
        border: place ? rgba(placeColor(place.tone), 0.8) : border(lvl.border),
        borderWidth: bw,
        radius: T.geometry.folderRadius * dpr,
        alpha,
      });
      const lit = (levels === Infinity && (flags & Flag.ON_PATH) !== 0) || halo.has(i);
      b.push(x + bw, y + bw, w - 2 * bw, headerH, headerGround(f, i, o, lit), {
        radius: (T.geometry.folderRadius - 1) * dpr,
        topOnly: true,
        alpha,
      });
      const head = headerLabel(f, i, o, lit);
      texts.push(head.text);
      tags.push(...head.tags);
      const glow = headerLight(f, i, o, lit);
      if (glow) lights.push([glow, f.known!.get(i)!]);
      continue;
    }

    let fill: RGBA;
    let text: string;
    let sub: string;
    let line1 = name;
    let line2 = o.diff && f.delta ? changeText(Number(f.delta[i]), size, f.dstat?.[i], o.diff.formatDelta, o.formatSize) : o.formatSize(size);
    let weight = 500;
    let alpha = dim ? T.dimOpacity : 1;
    if (kind === Kind.FREE || kind === Kind.UNKNOWN || kind === Kind.PENDING) {
      const S = kind === Kind.FREE ? T.free : kind === Kind.UNKNOWN ? T.unknown : T.pending;
      if (dim) alpha = kind === Kind.PENDING ? T.dimOpacity : 0.55;
      fill = rgba(S.stripeA);
      b.push(x, y, w, h, fill, {
        border: rgba(S.border),
        borderWidth: bw,
        pattern: kind === Kind.UNKNOWN ? Pattern.STRIPES_45 : Pattern.STRIPES_135,
        patternColor: rgba(S.stripeB),
        patternSize: (kind === Kind.UNKNOWN ? 3 : kind === Kind.PENDING ? 8 : T.geometry.stripeWidth) * dpr,
        radius: T.geometry.folderRadius * dpr,
        dashed: kind !== Kind.FREE,
        alpha,
      });
      text = S.text;
      sub = S.sub;
      if (kind === Kind.FREE) line1 = t("可用空间");
      if (kind === Kind.UNKNOWN) line1 = o.scanning ? t("未知空间 · 尚未扫描") : t("未知空间");
      if (kind === Kind.PENDING) {
        line2 = t("等待扫描…");
        weight = 600;
      }
    } else if (place?.hollow && !o.diff) {
      // not entered, or only online: nothing solid is here
      fill = rgba(T.pending.stripeA);
      b.push(x, y, w, h, fill, {
        border: rgba(placeColor(place.tone)),
        borderWidth: bw,
        pattern: Pattern.STRIPES_135,
        patternColor: rgba(T.pending.stripeB),
        patternSize: 5 * dpr,
        radius: blockRadius(kind, T.geometry) * dpr,
        dashed: true,
        alpha,
      });
      text = T.pending.text;
      sub = T.pending.sub;
      if (kind === Kind.COLLAPSED) line2 = t("没有进去扫描");
    } else {
      fill = fillOf(f, i, o.colorMode, o.classIds, o.diff?.tiers, o.classColors);
      const aggregate = kind === Kind.SMALL || kind === Kind.MORE;
      // among its own class: half the gap to the next one, and corners to match
      const up = f.parent[i]!;
      const close = one && up >= 0 && one.uniform(up) >= 0 ? Math.round(dpr) : 0;
      const radius = (blockRadius(kind, T.geometry) - (close ? 1.5 : 0)) * dpr;
      b.push(x, y, w + close, h + close, fill, {
        border: place ? placeEdge(place.tone, fill) : undefined,
        borderWidth: place ? Math.max(1, Math.round(1.5 * dpr)) : 0,
        radius,
        pattern: aggregate ? Pattern.DOTS : Pattern.NONE,
        patternColor: aggregate ? rgba(luminance(fill) > 0.18 ? T.dot.onLight : T.dot.onDark) : NONE,
        patternSize: 6 * dpr,
        // aggregates keep their dots
        ...(o.diff && !aggregate && isMoved(f.dstat?.[i]) ? fillStripes(fill, dpr) : null),
        alpha,
      });
      [text, sub] = labelColors(fill);
      if (aggregate) {
        line1 = kind === Kind.SMALL ? t("{n} 个小项", { n: o.formatInt(f.count_[i]!) }) : t("+{n} 项", { n: o.formatInt(f.count_[i]!) });
        weight = 400;
      } else if (kind === Kind.COLLAPSED) {
        weight = flags & Flag.FOLDER_HIT ? 700 : 600;
      }
    }

    // labels (UI-TM-14..17): the backend decided the level; aggregates and special blocks follow
    // the same thresholds with their own text
    const cw = w / dpr;
    const ch = h / dpr;
    // a folded known place: the light falls into it from its upper edge
    const at = kind === Kind.COLLAPSED ? knownAt(f, i, o) : undefined;
    const also = at?.part === "whole" ? alsoText(at.name, `500 ${10.5 * fsc * dpr}px ${FONT_UI}`, fill, text, at.mark) : undefined;
    if (at?.part === "whole" && !at.mark) {
      const s = strength(at);
      const down = shedRoom(fill, [{ ink: text, x: 6, away: 10 }, { ink: sub, x: 6, away: 24 }], REACH.whole, DEPTH.folded, SHED.folded * s);
      lights.push([{ x, y, w, h, line: (LINE / 2) * dpr, lit: LINE_ALPHA * s, up: 0, down, deep: DEPTH.folded * dpr, radius: T.geometry.folderRadius * dpr }, at]);
    }
    const first = texts.length;
    const show = lbl & Label.NAME || (kind >= Kind.SMALL && cw >= 30 && ch >= 15);
    if (show) {
      const big = (lbl & Label.BIG) !== 0;
      const short = (lbl & Label.SHORT) !== 0 || ch < 22;
      const fs = short ? 10.5 : big ? 13 : 11;
      const right = (f.tag[i] ? 22 : 5) * dpr;
      const top = (big ? 6 : 4) * dpr;
      const y1 = short ? y + h / 2 + fs * dpr * 0.36 : y + top + fs * dpr * 0.92;
      const title: TextItem = {
        x: x + 6 * dpr,
        y: y1,
        text: line1,
        font: `${weight} ${fs * fsc * dpr}px ${FONT_UI}`,
        color: text,
        maxWidth: w - 6 * dpr - right,
        least: one ? 3 : undefined,
        alpha,
        row: i,
      };
      const named = place ? withIcon(title, place.icon, place.hollow ? placeColor(place.tone) : text, fsc * dpr) : title;
      texts.push(withBar(named, barColor(at, fill, text), fsc * dpr));
      const sizeLine = lbl & Label.SIZE || (kind >= Kind.SMALL && cw >= 42 && ch >= 31);
      // what it is: a line of its own where there is room, else after the size or the name
      const own = !!also && !short && !!sizeLine && ch >= 54;
      if (also && (short || !sizeLine)) texts[texts.length - 1]!.also = also;
      if (own) texts.push({ x: x + 6 * dpr, y: y1 + (big ? 31 : 28) * dpr, text: "", font: also.font, color: text, maxWidth: w - 11 * dpr, also, alpha, row: i });
      if (!short && sizeLine) {
        texts.push({
          x: x + 6 * dpr,
          y: y1 + (big ? 16 : 14) * dpr,
          text: line2,
          font: `400 ${(big ? 11.5 : 10.5) * fsc * dpr}px ${FONT_MONO}`,
          color: sub,
          maxWidth: w - 11 * dpr,
          also: own ? undefined : also,
          alpha,
          row: i,
        });
      }
    }
    if (f.tag[i] && w >= 22 * dpr && h >= 18 * dpr) tags.push({ x: x + w - 18 * dpr, y: y + 4 * dpr, tag: f.tag[i]!, alpha, row: i });
    // 「新增」 / 「已删除」 / 「搬走」 / 「搬来」 on blocks of at least 70 × 40 (UI-W6-16, W6 待定 7)
    const badge = rowBadge(f.dstat, i, f.parent[i]!);
    const spot = badge && cw >= 70 && ch >= 40 ? badgeInBlock({ x, y, w, h }, texts.slice(first), f.tag[i]! > 0, badge, dpr) : null;
    if (badge && spot) tags.push({ ...spot, tag: 0, alpha, badge, row: i });
  }

  // the light on the known places, over what is in them
  for (const [box, at] of lights) {
    if (box.w < 14 * dpr || box.h < 10 * dpr) continue;
    const g = glowOf(box, at, dpr);
    b.push(box.x, box.y, box.w, g.h, g.fill, g.shape);
  }

  // state layers: hover inset, then the selection on top (UI-TM-28, UI-TM-30)
  if (o.hovered >= 0 && o.hovered < f.count && o.hoverHighlight !== false) {
    const i = o.hovered;
    b.push(f.x[i]!, f.y[i]!, f.w[i]!, f.h[i]!, NONE, {
      border: rgba(T.state.hoverInset),
      borderWidth: bw,
      radius: (f.kind[i] === Kind.FILE || f.kind[i]! >= Kind.SMALL ? T.geometry.fileRadius : T.geometry.folderRadius) * dpr,
    });
  }
  if (selected >= 0) {
    const i = selected;
    const r = Math.round(T.geometry.selectRingWidth * dpr);
    const [x, y, w, h] = [f.x[i]!, f.y[i]!, f.w[i]!, f.h[i]!];
    // the shadow falls around the selection, not on it: it is drawn over the blocks, so it leaves a
    // hole where the selected block (and everything inside it) lies, as the flame graphs redraw
    // their selected row over its shadow
    const dy = 12 * dpr;
    if (o.selectionShadow !== false)
      b.push(x - 2 * r, y - 2 * r + dy, w + 4 * r, h + 4 * r, rgba(P.treemap.state.selectShadow), {
        pattern: Pattern.SHADOW,
        patternSize: 32 * dpr,
        radius: 7 * dpr,
        border: [0, -dy, w, h],
        patternColor: [blockRadius(f.kind[i]!, T.geometry) * dpr, 0, 0, 0],
      });
    b.push(x - 2 * r, y - 2 * r, w + 4 * r, h + 4 * r, NONE, { border: rgba(T.state.selectOuter), borderWidth: r, radius: 7 * dpr });
    b.push(x - r, y - r, w + 2 * r, h + 2 * r, NONE, { border: rgba(T.state.selectRing), borderWidth: r, radius: 6 * dpr });
  }
  return { instances: b.data, count: b.n, texts, tags };
}
