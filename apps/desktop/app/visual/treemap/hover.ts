// The treemap's row under the pointer (visual/hoverLook.ts): the white line in the block, and the
// headers of the folders it is in, lit. A lit header is drawn again as a whole, name and size too.

import { palette } from "@/lib/theme";
import { blockRadius, headerBand, headerLabel, headerLight, levelGround, type PaintOptions, rgba } from "@/treemap/paint";
import { drawTags, drawTexts, prepareTexts } from "@/treemap/text";

import { Flag } from "../frame";
import { cssOf, type HoverLook, type HoverPatch, NO_HOVER } from "../hoverLook";
import { paintGlow } from "../known";
import type { Hit, RectFrame } from "../types";

/** Rows around `row` that are lit for it, nearest first. */
function around(f: RectFrame, row: number, levels: number): number[] {
  const out: number[] = [];
  for (let p = f.parent[row]!; p >= 0 && out.length < levels; p = f.parent[p]!) out.push(p);
  return out;
}

export function treemapHover(f: RectFrame, o: PaintOptions, hit: Hit): HoverLook {
  if (!(hit >= 0 && hit < f.count)) return NO_HOVER;
  const T = palette().treemap;
  const { dpr } = o;
  const levels = o.haloLevels ?? Infinity;
  const selected = f.flags.findIndex((fl) => (fl & Flag.SELECTED) !== 0);
  // lit for the selection already, in the picture itself
  const lit = new Set(selected >= 0 && levels !== Infinity ? around(f, selected, levels) : []);
  const over = around(f, hit, levels)
    .filter((i) => !lit.has(i) && !(levels === Infinity && f.flags[i]! & Flag.ON_PATH))
    .flatMap((i): HoverPatch[] => {
      const { radius, ...band } = headerBand(f, i, o);
      // what lies in the folder is drawn over the header's last pixels
      let below = Infinity;
      for (let c = i + 1; c < f.count; c++) if (f.parent[c] === i) below = Math.min(below, f.y[c]!);
      band.h = Math.min(band.h, below - band.y);
      if (band.w <= 0 || band.h <= 0) return [];
      return [
        {
          key: `header ${i}`,
          box: band,
          paint(ctx) {
            if (selected >= 0) {
              // the rings around the selection lie over the headers beside it
              const r = 2 * Math.round(T.geometry.selectRingWidth * dpr);
              ctx.beginPath();
              ctx.rect(band.x, band.y, band.w, band.h);
              ctx.roundRect(f.x[selected]! - r, f.y[selected]! - r, f.w[selected]! + 2 * r, f.h[selected]! + 2 * r, 7 * dpr);
              ctx.clip("evenodd");
            }
            const alpha = f.flags[i]! & Flag.DIM ? 0.45 : 1;
            ctx.beginPath();
            ctx.roundRect(band.x, band.y, band.w, band.h, [radius, radius, 0, 0]);
            for (const fill of [cssOf(levelGround(f, i, o)), cssOf(rgba(T.halo.bg), alpha)]) {
              ctx.fillStyle = fill;
              ctx.fill();
            }
            const light = headerLight(f, i, o, true);
            if (light) paintGlow(ctx, light, f.known!.get(i)!, dpr);
            const { text, tags } = headerLabel(f, i, o, true);
            drawTexts(ctx, prepareTexts(ctx, [text]));
            drawTags(ctx, tags, dpr);
          },
        },
      ];
    });
  if (o.hoverHighlight === false) return { under: [], over };
  const box = { x: f.x[hit]!, y: f.y[hit]!, w: f.w[hit]!, h: f.h[hit]! };
  return { under: [{ key: "line", box, radius: blockRadius(f.kind[hit]!, T.geometry) * dpr, line: { color: T.state.hoverInset, width: Math.max(1, Math.round(dpr)) } }], over };
}
