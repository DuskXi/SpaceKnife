// The flame graph's row under the pointer (visual/hoverLook.ts): the white line in its bar, and the
// light on the bars it stands on, the zoom root's as the last. (Their labels don't change.)

import { palette } from "@/lib/theme";

import { haloOverlay } from "../colors";
import { Flag } from "../frame";
import { cssOf, type HoverLook, type HoverShape } from "../hoverLook";
import { HIT_ROOT, type Hit, type PaintSettings, type RectFrame } from "../types";
import { flameGeometry, rootBar } from "./geometry";
import { haloOf, selectedOf } from "./paint";

export function flameHover(f: RectFrame, s: PaintSettings, hit: Hit): HoverLook {
  const T = palette().treemap;
  const HALO = haloOverlay();
  const { dpr } = f.info;
  const radius = T.geometry.fileRadius * dpr;
  const dimmed = (flags: number) => cssOf(HALO, flags & Flag.DIM ? T.dimOpacity : 1);
  // lit for the selection already, in the picture itself
  const was = haloOf(f, selectedOf(f), s.haloLevels);
  const lit = haloOf(f, hit, s.haloLevels);
  const under = lit.rows.filter((i) => !was.rows.includes(i)).map((i): HoverShape => ({ key: `bar ${i}`, box: { x: f.x[i]!, y: f.y[i]!, w: f.w[i]!, h: f.h[i]! }, radius, fill: dimmed(f.flags[i]!) }));
  const bar = rootBar(f);
  if (lit.root && !was.root && bar) under.push({ key: `bar ${HIT_ROOT}`, box: bar, radius, fill: dimmed(f.info.root!.flags) });
  const box = s.hoverHighlight ? flameGeometry.bounds(f, hit) : null;
  if (box) under.push({ key: "line", box, radius, line: { color: T.state.hoverInset, width: Math.max(1, Math.round(dpr)) } });
  return { under, over: [] };
}
