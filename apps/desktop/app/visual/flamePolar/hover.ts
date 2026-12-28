// The polar flame graph's row under the pointer (visual/hoverLook.ts): the white line in its sector,
// the light on the sectors inward from it and on the disc, and the disc's text, which names it.

import { palette } from "@/lib/theme";

import { center, haloOverlay } from "../colors";
import { Flag } from "../frame";
import { cssOf, type HoverLook, type HoverPatch, type HoverShape, SvgPath } from "../hoverLook";
import { HIT_ROOT, type Hit, type PaintSettings, type PolarFrame } from "../types";
import { discRadius, polarGeometry, polarOf } from "./geometry";
import { centreLabel, drawLabels, type PreparedLabel, prepareLabels } from "./labels";

/** `lit`: what is lit in the picture itself, for the selection; `labels`: those of the rows. */
export function polarHover(f: PolarFrame, s: PaintSettings, hit: Hit, lit: { rows: ReadonlySet<number>; disc: boolean }, labels: readonly PreparedLabel[]): HoverLook {
  const g = polarOf(f);
  const under: HoverShape[] = [];
  const over: HoverPatch[] = [];
  const root = f.info.root;
  const row = hit >= 0 && hit < f.count;
  if (!g || (!row && hit !== HIT_ROOT)) return { under, over };
  const T = palette().treemap;
  const HALO = haloOverlay();
  const { dpr } = f.info;
  const rd = discRadius(g);
  const dimmed = (flags: number) => (flags & Flag.DIM ? T.dimOpacity : 1);
  const shape = (key: string, of: Hit, inset: number, more: Partial<HoverShape>) => {
    const b = polarGeometry.bounds(f, of);
    const path = new SvgPath();
    if (!b || !polarGeometry.path(f, of, inset, path)) return;
    const [x, y] = [Math.floor(b.x) - 1, Math.floor(b.y) - 1];
    under.push({ key, box: { x, y, w: Math.ceil(b.x + b.w) + 1 - x, h: Math.ceil(b.y + b.h) + 1 - y }, path: String(path), ...more });
  };

  let disc = lit.disc;
  const rows: number[] = [];
  if (row) {
    let p = f.parent[hit]!;
    for (let n = 0; n < s.haloLevels; n++) {
      if (p < 0) {
        disc = true;
        break;
      }
      if (!lit.rows.has(p)) rows.push(p);
      p = f.parent[p]!;
    }
  }
  const above = cssOf(HALO, root ? dimmed(root.flags) : 1);
  if (disc && !lit.disc && root) shape("disc", HIT_ROOT, 0, { fill: above });
  for (const i of rows) shape(`sector ${i}`, i, 0, { fill: cssOf(HALO, dimmed(f.flags[i]!)) });
  const width = Math.max(1, Math.round(dpr));
  if (s.hoverHighlight) shape("line", hit, width / 2, { line: { color: T.state.hoverInset, width } });

  // a lit row's size line takes the name's colour: the light takes the contrast that the size line's
  // lighter ink has to spare (UI-TM-29)
  const on = new Set(rows);
  for (const it of labels) {
    if (it.row === undefined || !on.has(it.row) || !it.lines.some((l, k) => l.lit && it.shown[k])) continue;
    const r = Math.ceil(Math.hypot(it.maxWidth / 2, 20 * s.fontScale * dpr)) + 2;
    const [x, y] = [Math.floor(it.x - r), Math.floor(it.y - r)];
    over.push({ key: `label ${it.row}`, box: { x, y, w: 2 * r + 1, h: 2 * r + 1 }, paint: (ctx) => drawLabels(ctx, [it], 1, on) });
  }
  const label = row && root && rd > 0 ? centreLabel(f, s, hit) : null;
  if (label) {
    const [w, h] = [Math.ceil(0.8 * g.hole), Math.ceil(0.8 * rd)];
    over.push({
      key: `centre ${hit}`,
      box: { x: g.cx - w, y: g.cy - h, w: 2 * w, h: 2 * h },
      paint(ctx) {
        // in place of the root's name
        ctx.beginPath();
        ctx.arc(g.cx, g.cy, rd - 2 * dpr, 0, 2 * Math.PI);
        for (const fill of [cssOf(center().bg), ...(disc ? [above] : [])]) {
          ctx.fillStyle = fill;
          ctx.fill();
        }
        drawLabels(ctx, prepareLabels(ctx, [label]));
      },
    });
  }
  return { under, over };
}
