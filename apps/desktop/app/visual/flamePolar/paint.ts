// Turns a polar.v1 frame into sector instances for sectors.ts, labels and tag markers: the centre
// disc and one sector per row in the picture, the halo, the hover outline and the selection in an
// overlay that a hover rewrites on its own. Colours follow the flame graph's rules (docs/visuals.md):
// the compare scale, then 「顶层分支」, then file colours with ring tones for folders.

import type { PolarGeometry } from "@/protocol/generated";
import { isMoved, rowBadge } from "@/lib/diff";
import { palette } from "@/lib/theme";
import { fillOf, fillStripes, labelColors, Pattern, placeEdge, rgba, type RGBA, type TagItem } from "@/treemap/paint";

import { badgeInSector } from "../changeBadge";
import { branchFill, center, folderFill, haloOverlay } from "../colors";
import { Flag, Kind } from "../frame";
import { BAR, barColor, DEPTH, flatInk, lightColors, LINE_ALPHA, REACH, SHED, shedRoom, strength } from "../known";
import { placeColor, rowPlace } from "../places";
import { HIT_ROOT, type Hit, type PaintSettings, type PolarFrame } from "../types";
import { discRadius, polarGeometry, polarOf, TURN } from "./geometry";
import { rowLabel, type LabelSpec } from "./labels";

/** Floats per instance. */
export const STRIDE = 24;
/** Where each attribute of an instance starts (floats); sectors.ts binds them in this order. */
export const SLOT = {
  /** t0, t1 (turns from 12 o'clock), r0, r1 (px) */
  sector: 0,
  fill: 4,
  border: 8,
  pattern: 12,
  /** border width, pattern, pattern size, dashed */
  shape: 16,
  /** alpha, gap, inset (negative: grown, the selection rings and shadow), fresh */
  extra: 20,
} as const;

const NONE: RGBA = [0, 0, 0, 0];

function luminance([r, g, b]: RGBA): number {
  const f = (x: number) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

export interface SectorStyle {
  border?: RGBA;
  borderWidth?: number;
  pattern?: number;
  patternColor?: RGBA;
  patternSize?: number;
  dashed?: boolean;
  alpha?: number;
  /** the frame's seam gap (PolarGeometry.gap); 0 draws the sector edge to edge */
  gap?: number;
  /** outline moved in by this many px; negative grows it */
  inset?: number;
  /** Pattern.GLOW: how deep it sheds, of the ring; the place is new in the picture */
  deep?: number;
  fresh?: boolean;
}

/** Instances in a buffer that only grows: a repaint reuses the array it is given. */
export class SectorBuilder {
  data: Float32Array;
  n = 0;

  constructor(reuse: Float32Array | null | undefined, capacity: number) {
    this.data = reuse && reuse.length >= capacity * STRIDE ? reuse : new Float32Array(Math.max(64, capacity) * STRIDE);
  }

  push(t0: number, t1: number, r0: number, r1: number, fill: RGBA, o: SectorStyle = {}): void {
    if ((this.n + 1) * STRIDE > this.data.length) {
      const next = new Float32Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    const d = this.data;
    const at = this.n++ * STRIDE;
    d[at + SLOT.sector] = t0;
    d[at + SLOT.sector + 1] = t1;
    d[at + SLOT.sector + 2] = r0;
    d[at + SLOT.sector + 3] = r1;
    d.set(fill, at + SLOT.fill);
    d.set(o.border ?? NONE, at + SLOT.border);
    d.set(o.patternColor ?? NONE, at + SLOT.pattern);
    d[at + SLOT.shape] = o.borderWidth ?? 0;
    d[at + SLOT.shape + 1] = o.pattern ?? Pattern.NONE;
    d[at + SLOT.shape + 2] = o.patternSize ?? 0;
    d[at + SLOT.shape + 3] = o.deep ?? (o.dashed ? 1 : 0);
    d[at + SLOT.extra] = o.alpha ?? 1;
    d[at + SLOT.extra + 1] = o.gap ?? 0;
    d[at + SLOT.extra + 2] = o.inset ?? 0;
    d[at + SLOT.extra + 3] = o.fresh ? 1 : 0;
  }
}

/** Fill of a sector (not FREE / UNKNOWN / PENDING, which are striped): the compare scale, then
 * 「顶层分支」, then the file colours (fillOf) with ring tones for folders. */
export function sectorFill(f: PolarFrame, i: number, s: PaintSettings): RGBA {
  const kind = f.kind[i]!;
  if (s.diffTiers && f.delta) return fillOf(f, i, s.colorMode, s.classIds, s.diffTiers, s.classColors);
  if (s.colorMode === "branch") return branchFill(f.branch ? f.branch[i]! : 0, f.depth[i]!);
  if (kind === Kind.FOLDER || kind === Kind.COLLAPSED) return folderFill(f, i, s);
  return fillOf(f, i, s.colorMode, s.classIds, undefined, s.classColors);
}

export interface Painted {
  instances: Float32Array;
  count: number;
}

export interface PolarOverlay extends Painted {
  /** the rows lit (the halo), whose labels take their lit colours */
  lit: Set<number>;
  /** and the disc */
  disc: boolean;
}

export interface PolarPaint extends Painted {
  labels: LabelSpec[];
  tags: TagItem[];
  /** the selected row, -1 when none is drawn */
  selected: number;
}

/** Instances the overlay holds at most: the halo of the hovered and of the selected row (each up
 * to `haloLevels` ancestors, the centre disc among them), the selection's shadow with the row
 * lifted above it (and its halo again), the hover outline, the selection's double ring. */
export const overlayLimit = (haloLevels: number, rings: number): number => 2 * Math.min(haloLevels, rings + 1) + 6;

/** Push a row's sector; returns its opacity and label colours. */
function pushRow(b: SectorBuilder, f: PolarFrame, g: PolarGeometry, i: number, s: PaintSettings): { alpha: number; text: string; sub: string } {
  const T = palette().treemap;
  const kind = f.kind[i]!;
  const dim = (f.flags[i]! & Flag.DIM) !== 0;
  const dpr = f.info.dpr;
  const [t0, t1, r0, r1] = [f.a0[i]! / g.unit, f.a1[i]! / g.unit, f.r0[i]!, f.r1[i]!];
  let alpha = dim ? T.dimOpacity : 1;
  if (kind === Kind.FREE || kind === Kind.UNKNOWN || kind === Kind.PENDING) {
    const S = kind === Kind.FREE ? T.free : kind === Kind.UNKNOWN ? T.unknown : T.pending;
    if (dim) alpha = kind === Kind.PENDING ? T.dimOpacity : 0.55;
    const edge = rgba(S.border);
    b.push(t0, t1, r0, r1, rgba(S.stripeA), {
      border: [edge[0], edge[1], edge[2], Math.min(1, edge[3] * s.borderContrast)],
      borderWidth: Math.max(1, Math.round(dpr)),
      pattern: kind === Kind.UNKNOWN ? Pattern.STRIPES_45 : Pattern.STRIPES_135,
      patternColor: rgba(S.stripeB),
      patternSize: (kind === Kind.UNKNOWN ? 3 : kind === Kind.PENDING ? 8 : T.geometry.stripeWidth) * dpr,
      dashed: kind !== Kind.FREE,
      alpha,
      gap: g.gap,
    });
    return { alpha, text: S.text, sub: S.sub };
  }
  const place = rowPlace(kind, f.flags[i]!);
  if (place?.hollow && !(s.diffTiers && f.delta)) {
    // not entered, or only online: nothing solid is here
    b.push(t0, t1, r0, r1, rgba(T.pending.stripeA), {
      border: rgba(placeColor(place.tone)),
      borderWidth: Math.max(1, Math.round(dpr)),
      pattern: Pattern.STRIPES_135,
      patternColor: rgba(T.pending.stripeB),
      patternSize: 5 * dpr,
      dashed: true,
      alpha,
      gap: g.gap,
    });
    return { alpha, text: T.pending.text, sub: T.pending.sub };
  }
  const fill = sectorFill(f, i, s);
  const aggregate = kind === Kind.SMALL || kind === Kind.MORE;
  b.push(t0, t1, r0, r1, fill, {
    border: place ? placeEdge(place.tone, fill) : undefined,
    borderWidth: place ? Math.max(1, Math.round(1.5 * dpr)) : 0,
    pattern: aggregate ? Pattern.DOTS : Pattern.NONE,
    patternColor: aggregate ? rgba(luminance(fill) > 0.18 ? T.dot.onLight : T.dot.onDark) : NONE,
    patternSize: 6 * dpr,
    ...(s.diffTiers && !aggregate && isMoved(f.dstat?.[i]) ? fillStripes(fill, dpr) : null),
    alpha,
    gap: g.gap,
  });
  const [text, sub] = labelColors(fill);
  return { alpha, text, sub };
}

/** The picture of a frame: the centre disc, then the rows in order. */
export function paintFrame(f: PolarFrame, s: PaintSettings, reuse?: Float32Array | null): PolarPaint {
  const T = palette().treemap;
  const g = polarOf(f);
  const known = s.diffTiers && f.delta ? null : f.known;
  const b = new SectorBuilder(reuse, f.count + 1 + (known?.size ?? 0));
  const labels: LabelSpec[] = [];
  const tags: TagItem[] = [];
  let selected = -1;
  if (!g) return { instances: b.data, count: 0, labels, tags, selected };
  const dpr = f.info.dpr;
  const tagAt = (hit: Hit, tag: number, alpha: number) => {
    const p = polarGeometry.anchor(f, hit, "tag");
    if (p) tags.push({ x: p.x - 7 * dpr, y: p.y - 7 * dpr, tag, alpha, row: hit });
  };

  const root = f.info.root;
  const rd = discRadius(g);
  if (root && rd > 0) {
    const alpha = root.flags & Flag.DIM ? T.dimOpacity : 1;
    b.push(0, 1, 0, rd, center().bg, { alpha });
    if (root.tag) tagAt(HIT_ROOT, root.tag, alpha);
  }

  for (let i = 0; i < f.count; i++) {
    if (f.flags[i]! & Flag.SELECTED) selected = i;
    const { alpha, text, sub } = pushRow(b, f, g, i, s);
    const label = rowLabel(f, i, s, text, sub, alpha);
    // a known place marked flat: with the bar in front of its name, or by the colour of that
    const k = known?.get(i);
    if (label && k?.mark && !(f.flags[i]! & Flag.DIM)) {
      const [fill, px] = [sectorFill(f, i, s), dpr * s.fontScale];
      if (k.mark === "bar") label.bar = { color: barColor(k, fill, text) ?? text, w: BAR.w * px, h: BAR.h * px, room: BAR.room * px };
      else label.lines[0]!.color = flatInk(fill, text);
    }
    if (label) labels.push(label);
    if (f.tag[i]) tagAt(i, f.tag[i]!, alpha);
    // 「新增」 / 「已删除」 / 「搬走」 / 「搬来」 where the sector holds a 70 × 40 box (UI-W6-16)
    const badge = rowBadge(f.dstat, i, f.parent[i]!);
    const spot = badge && polarGeometry.anchor(f, i, "badge") ? badgeInSector({ cx: g.cx, cy: g.cy, r0: f.r0[i]!, r1: f.r1[i]!, t0: f.a0[i]! / g.unit, t1: f.a1[i]! / g.unit, gap: g.gap }, label, badge, dpr) : null;
    if (badge && spot) tags.push({ ...spot, tag: 0, alpha, badge, row: i });
  }
  // the light on the known folders: along the outer arc, where what is in them is
  for (const [i, k] of known ?? []) {
    if (k.mark) continue;
    if ((f.a1[i]! - f.a0[i]!) * (TURN / g.unit) * f.r1[i]! < 8 * dpr || (f.flags[i]! & Flag.DIM) !== 0) continue;
    const [c1, c2, c3] = lightColors();
    const p = strength(k);
    // its label lies in the middle of the ring, a line on each side
    const ring = (f.r1[i]! - f.r0[i]!) / dpr;
    const fill = sectorFill(f, i, s);
    const x = Math.max(0, (((f.a1[i]! - f.a0[i]!) * (TURN / g.unit) * f.r1[i]!) / dpr) / 2 - 60);
    const shed = shedRoom(fill, labelColors(fill).map((ink) => ({ ink, x, away: Math.max(3, ring / 2 - 7) })), REACH[k.part], DEPTH.bar * ring, SHED.bar * p);
    b.push(f.a0[i]! / g.unit, f.a1[i]! / g.unit, f.r0[i]!, f.r1[i]!, [c1[0], c1[1], c1[2], LINE_ALPHA * p], {
      border: [c2[0], c2[1], c2[2], k.part === "link" ? 0 : shed],
      patternColor: c3,
      borderWidth: (k.part === "link" ? 1 : 2) * dpr,
      pattern: Pattern.GLOW,
      patternSize: REACH[k.part] * dpr,
      deep: DEPTH.bar,
      fresh: k.fresh,
      gap: g.gap,
    });
  }
  return { instances: b.data, count: b.n, labels, tags, selected };
}

/** The overlay: the halo over the ancestors of the hovered and the selected row (the centre disc
 * too); the selection's shadow with the row drawn again above it; the hover outline; the
 * selection's double ring on top. */
export function paintOverlay(f: PolarFrame, s: PaintSettings, hovered: Hit, selected: number, reuse?: Float32Array | null): PolarOverlay {
  const P = palette();
  const T = P.treemap;
  const HALO = haloOverlay();
  const g = polarOf(f);
  const b = new SectorBuilder(reuse, overlayLimit(s.haloLevels, g?.rings ?? 0));
  if (!g) return { instances: b.data, count: 0, lit: new Set(), disc: false };
  const dpr = f.info.dpr;
  const gap = g.gap;
  const rd = discRadius(g);
  const disc = !!f.info.root && rd > 0;
  const row = (i: number) => [f.a0[i]! / g.unit, f.a1[i]! / g.unit, f.r0[i]!, f.r1[i]!] as const;
  const dimmed = (flags: number) => (flags & Flag.DIM ? T.dimOpacity : 1);
  const hovering = hovered >= 0 && hovered < f.count;
  const picked = selected >= 0 && selected < f.count;

  // ancestors lit around the hovered and the selected row (UI-TM-29), up to haloLevels
  const levels = s.haloLevels;
  const lit = new Set<number>();
  let litDisc = false;
  const light = (from: number) => {
    let p = f.parent[from]!;
    for (let n = 0; n < levels; n++) {
      if (p < 0) {
        litDisc = true;
        return;
      }
      lit.add(p);
      p = f.parent[p]!;
    }
  };
  if (hovering) light(hovered);
  if (levels === Infinity) {
    // all of the selection's path, as the backend marked it
    for (let i = 0; i < f.count; i++)
      if (f.flags[i]! & Flag.ON_PATH) {
        lit.add(i);
        litDisc = true;
      }
    if (picked) litDisc = true;
  } else if (picked) light(selected);
  if (litDisc && disc) b.push(0, 1, 0, rd, HALO, { alpha: dimmed(f.info.root!.flags) });
  for (const i of [...lit].sort((p, q) => p - q)) b.push(...row(i), HALO, { gap, alpha: dimmed(f.flags[i]!) });

  // the selection's shadow falls around it, not on it: the row goes again on top (UI-W7-31)
  const r = Math.round(T.geometry.selectRingWidth * dpr);
  if (picked && s.selectionShadow) {
    b.push(...row(selected), rgba(P.treemap.state.selectShadow), { pattern: Pattern.SHADOW, patternSize: 32 * dpr, gap, inset: -2 * r });
    pushRow(b, f, g, selected, s);
    if (lit.has(selected)) b.push(...row(selected), HALO, { gap, alpha: dimmed(f.flags[selected]!) });
  }

  // hover: a white inset (UI-TM-28)
  if (s.hoverHighlight) {
    const inset = { border: rgba(T.state.hoverInset), borderWidth: Math.max(1, Math.round(dpr)), gap };
    if (hovering) b.push(...row(hovered), NONE, inset);
    else if (hovered === HIT_ROOT && disc) b.push(0, 1, 0, rd, NONE, inset);
  }

  // the selection's dark outer ring and white inner ring on top (UI-TM-30)
  if (picked) {
    b.push(...row(selected), NONE, { border: rgba(T.state.selectOuter), borderWidth: r, gap, inset: -2 * r });
    b.push(...row(selected), NONE, { border: rgba(T.state.selectRing), borderWidth: r, gap, inset: -r });
  }
  return { instances: b.data, count: b.n, lit, disc: litDisc };
}

