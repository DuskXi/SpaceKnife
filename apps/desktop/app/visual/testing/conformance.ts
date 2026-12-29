// What every component's geometry must do for the host and the shell (docs/visuals.md): labels land
// on their own row, bounds hold anchors and outlines, nothing hits outside the canvas, and empty
// frames or HIT_NONE never throw. Run per registered component on its fixture scenes; [] = conforms.

import { GEOMETRY_COLUMNS, isWithin } from "../frame";
import type { Cell } from "../cells";
import { TOUCH } from "../picking";
import { HIT_NONE, HIT_ROOT, type Box, type Hit, type Pt, type VisualComponent, type VisualFrame, type VisualGeometry } from "../types";
import { PathRecorder } from "./fixtures";

/** Rows whose short side is below this carry no label and are not checked for one. */
const MIN_MINOR = 4;

const inside = (b: Box, p: Pt, tol: number) => p.x >= b.x - tol && p.x <= b.x + b.w + tol && p.y >= b.y - tol && p.y <= b.y + b.h + tol;
const fmt = (p: Pt) => `(${p.x.toFixed(1)}, ${p.y.toFixed(1)})`;

export function checkGeometry<F extends VisualFrame>(component: Pick<VisualComponent<F>, "layout" | "geometry">, f: F): string[] {
  const g = component.geometry;
  const errors: string[] = [];
  const guard = (what: string, fn: () => void) => {
    try {
      fn();
    } catch (e) {
      errors.push(`${what}: threw ${String(e)}`);
    }
  };
  const W = f.info.width;
  const H = f.info.height;

  if (component.layout !== f.layout) errors.push(`frame layout ${f.layout}, component layout ${component.layout}`);
  const cols = GEOMETRY_COLUMNS[f.layout] ?? [];
  for (const name of cols) if (f.geometry[name]?.length !== f.count) errors.push(`geometry column ${name} missing or not ${f.count} rows long`);

  for (let i = 0; i < f.count; i++) guard(`row ${i}`, () => checkTarget(g, f, i, errors));
  if (f.info.root) guard("root", () => checkTarget(g, f, HIT_ROOT, errors));

  const outside: Pt[] = [
    { x: -1, y: -1 },
    { x: W, y: H },
    { x: W + 10, y: H / 2 },
    { x: -10, y: H / 2 },
    { x: W / 2, y: -10 },
    { x: W / 2, y: H + 10 },
  ];
  for (const p of outside)
    guard(`hitTest ${fmt(p)}`, () => {
      const h = g.hitTest(f, p.x, p.y);
      if (h !== HIT_NONE) errors.push(`hitTest ${fmt(p)} outside the canvas gives ${h}`);
    });

  guard("HIT_NONE", () => {
    if (g.bounds(f, HIT_NONE) !== null) errors.push("HIT_NONE has bounds");
    for (const slot of ["label", "tag", "badge"] as const) if (g.anchor(f, HIT_NONE, slot) !== null) errors.push(`HIT_NONE has a ${slot} anchor`);
    if (g.path(f, HIT_NONE, 0, new PathRecorder())) errors.push("HIT_NONE has an outline");
    if (g.cell(f, HIT_NONE)) errors.push("HIT_NONE has a cell");
  });

  // a frame over all of the picture has all of each row, one of no size nothing, and one of a pixel in
  // the middle of a row's label that row
  guard("touches", () => {
    const all = g.touches(f, { x: -1, y: -1, w: W + 2, h: H + 2 });
    const none = g.touches(f, { x: W / 2, y: H / 2, w: 0, h: 0 });
    const beside = g.touches(f, { x: W + 20, y: 0, w: 50, h: H });
    for (let i = 0; i < f.count; i++) {
      const b = g.box(f, i);
      if (b.minor >= 1 && all[i] !== TOUCH.WHOLE) errors.push(`row ${i}: not all of it is in a frame around the picture`);
      if (none[i] || beside[i]) errors.push(`row ${i}: a frame that isn't over it touches it`);
      const a = b.minor >= MIN_MINOR ? g.anchor(f, i, "label") : null;
      if (a && g.hitTest(f, a.x, a.y) === i && !g.touches(f, { x: a.x - 0.5, y: a.y - 0.5, w: 1, h: 1 })[i]) errors.push(`row ${i}: a frame in the middle of it doesn't touch it`);
    }
  });

  const empty = emptied(f);
  guard("empty frame", () => {
    const h = g.hitTest(empty, W / 2, H / 2);
    if (h !== HIT_NONE && h !== HIT_ROOT) errors.push(`hitTest on an empty frame gives row ${h}`);
    for (const hit of [HIT_NONE, HIT_ROOT]) {
      g.bounds(empty, hit);
      g.anchor(empty, hit, "label");
      g.box(empty, hit);
      g.path(empty, hit, 0, new PathRecorder());
      g.cell(empty, hit, 0.5, 4);
    }
  });
  return errors;
}

/** A row's (or the root's) box, label anchor, bounds and outline agree with each other and with hitTest. */
function checkTarget<F extends VisualFrame>(g: VisualGeometry<F>, f: F, hit: Hit, errors: string[]): void {
  const who = hit === HIT_ROOT ? "root" : `row ${hit}`;
  const b = g.box(f, hit);
  if (!Number.isFinite(b.major) || !Number.isFinite(b.minor) || b.major < 0 || b.minor < 0) {
    errors.push(`${who}: box ${b.major} × ${b.minor}`);
    return;
  }
  if (b.minor < MIN_MINOR) return;
  const bounds = g.bounds(f, hit);
  if (!bounds) errors.push(`${who}: no bounds`);
  const a = g.anchor(f, hit, "label");
  if (!a) errors.push(`${who}: no label anchor (box ${b.major} × ${b.minor})`);
  else {
    const h = g.hitTest(f, a.x, a.y);
    const own = hit === HIT_ROOT ? h === HIT_ROOT : h >= 0 && isWithin(f, h, hit);
    if (!own) errors.push(`${who}: hitTest at its label anchor ${fmt(a)} gives ${h}`);
    if (bounds && !inside(bounds, a, 0)) errors.push(`${who}: label anchor ${fmt(a)} outside its bounds`);
  }
  for (const slot of ["tag", "badge"] as const) {
    const p = g.anchor(f, hit, slot);
    if (p && bounds && !inside(bounds, p, 0)) errors.push(`${who}: ${slot} anchor ${fmt(p)} outside its bounds`);
  }
  const rec = new PathRecorder();
  if (!g.path(f, hit, 0, rec)) errors.push(`${who}: no outline`);
  else if (!rec.ops.length) errors.push(`${who}: path() said true but drew nothing`);
  else if (bounds) {
    const off = rec.points().find((p) => !inside(bounds, p, 1));
    if (off) errors.push(`${who}: outline point ${fmt(off)} outside its bounds`);
  }
  // as a cell: a part of it is that much of its area, in it, and all of it at the end
  const space = g.space(f);
  const whole = g.cell(f, hit);
  if (!whole) return void errors.push(`${who}: no cell`);
  const area = (c: Cell) => (c[2] - c[0]) * (space.polar ? c[3] ** 2 - c[1] ** 2 : c[3] - c[1]);
  for (const part of [0, 0.25, 0.6, 1]) {
    const c = g.cell(f, hit, part, part ? 0 : 6);
    if (!c || c[0] < whole[0] || c[1] < whole[1] || c[2] > whole[2] || c[3] > whole[3]) errors.push(`${who}: a part of ${part} isn't in it`);
    else if (area(c) <= 0) errors.push(`${who}: nothing of a part of ${part}`);
    else if (part && b.minor >= 20 && Math.abs(area(c) / area(whole) - part) > 0.06) errors.push(`${who}: a part of ${part} is ${(area(c) / area(whole)).toFixed(2)} of it`);
  }
  // the label's anchor is in its cell too
  if (!a) return;
  const { polar } = space;
  const at = polar ? { x: (((Math.atan2(a.x - polar.cx, polar.cy - a.y) / (2 * Math.PI) + 1) % 1) * polar.unit), y: Math.hypot(a.x - polar.cx, a.y - polar.cy) } : a;
  if (!inside({ x: whole[0], y: whole[1], w: whole[2] - whole[0], h: whole[3] - whole[1] }, at, 1)) errors.push(`${who}: its cell doesn't hold its label anchor`);
}

/** The same frame with no rows (columns of length 0), info and root kept. */
function emptied<F extends VisualFrame>(f: F): F {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(f)) out[k] = ArrayBuffer.isView(v) ? new (v.constructor as new (n: number) => ArrayBufferView)(0) : v;
  out.geometry = Object.fromEntries(Object.keys(f.geometry).map((k) => [k, out[k] ?? new Int32Array(0)]));
  out.count = 0;
  out.names = [];
  out.rowOf = () => -1;
  out.info = { ...f.info, rows: 0, selected_row: null, flash: [] };
  return out as F;
}
