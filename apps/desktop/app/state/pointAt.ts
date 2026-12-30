// A row of a list, a legend or a chart that the pointer or the keyboard is on lights the blocks of
// the picture it stands for (UI-VZ-38): the program's own rows; what is on in a plugin's page comes
// through state/pluginHover.ts. One way for all of them:
//
//   import { vPoint } from "@/lib/vPoint";
//   <li v-point="{ view: viewId, cls: r.id, color: r.color }">
//
// The backend says which blocks those are (`view.lit`: a whole block, or how much of it), so a class,
// a tag or an age is found in folders too that are one block here. Passing over a row lights nothing;
// from row to row the light goes along; when the picture changes it is asked for again. Nothing of
// the view is changed.

import type { ViewLit, ViewLitParams } from "@/protocol/generated";
import { isMoved } from "@/lib/diff";
import { fmtSize } from "@/lib/format";
import { t } from "@/lib/i18n";
import { call } from "@/state/actions";
import { leftOut } from "@/state/leftOut";
import { lightUp } from "@/state/marks";
import { get, type Hint, type HintPart, setting, subscribe } from "@/state/store";
import { DStat } from "@/visual/frame";
import { partLabel } from "@/visual/inside";
import type { VisualFrame } from "@/visual/types";

export const POINT_KEY = "appearance.point_lights";

export type Change = "grow" | "shrink" | "new" | "moved";
/** What a row stands for: any of these, together what all of them hold for (a class in a folder). */
export interface Stands {
  /** a class, or a group or a kind in one: `code`, `code/build`, `code/rust` (ClassNode.id; where a
   * group and the one kind in it are called the same, they are the same files) */
  cls?: string;
  /** a filter; in the program's own syntax when none is named */
  filter?: string;
  syntax?: ViewLitParams["syntax"];
  tag?: ViewLitParams["tag"];
  special?: "free" | "unknown";
  /** what files are for, one of `tree.purposes`' groups in that folder (with `nodes`) */
  purpose?: string;
  /** files and folders, or where to look; `generation` they were read in (none: the picture's) */
  nodes?: readonly number[];
  generation?: number | null;
  /** the same by their paths */
  paths?: readonly string[];
  /** only something in those places: so many bytes of them, called this */
  some?: { size: number; name: string };
  /** blocks as this picture has them (a merged block is no file or folder); not looked for */
  keys?: readonly number[];
  /** of `nodes`, where it isn't any more (it moved): outlined only */
  was?: readonly number[];
  /** in a comparison: the blocks that grew, shrank, are new or moved */
  change?: Change;
  /** what of it can't be shown, said in a corner */
  short?: string;
  /** the row's own colour, `#rrggbb` */
  color?: string;
}

/** The pointer has to be on a row this long: on its way over a list it lights nothing. */
export const PASS_MS = 80;
/** A picture that changes all the time (a scan, a busy disk) is asked about again no more often. */
export const AGAIN_MS = 300;

/** Back on a row this soon after leaving the last one (the gap between two): it goes on. */
const GAP_MS = 120;

/** Which row it is: the same object for as long as it is that row. `stands`: read whenever it is
 *  asked, the list may have been read again since; null: nothing in the picture. */
export interface Row {
  view: string;
  stands: Stands | null;
  /** what it is called; with a name it is pointed out as well while the pointer is on one of its
   * blocks (state/under.ts) */
  name?: string;
}

let on: Row | null = null;
interface Lit {
  row: Row;
  view: string;
  hint: Hint;
}
/** the row that is lit, and the view it is lit in: the last one, till the next is known */
let lit: Lit | null = null;
/** what was, when the pointer left the rows, and when that was */
let was: Lit | null = null;
let left = -GAP_MS;
/** the last thing asked; the answer to anything before it is of no use */
let asked = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
/** the picture that was asked about, and what about the row (nothing yet: "") */
let seq = -1;
let what = "";
/** how often in a row there was no answer */
let failed = 0;
const TRIES = 3;

const enabled = (): boolean => setting(get(), POINT_KEY, true);
const seqOf = (viewId: string): number => get().views[viewId]?.frame?.info.seq ?? -1;

function later(ms: number): void {
  clearTimeout(timer);
  timer = setTimeout(() => ((timer = undefined), void ask()), ms);
}
const stop = () => (clearTimeout(timer), (timer = undefined));

/** The pointer or the keyboard is on a row. `ms`: how long it has to stay. */
export function pointAt(row: Row, ms = PASS_MS): void {
  if (on === row) return;
  if (lit && lit.view !== row.view) out();
  on = row;
  what = "";
  failed = 0;
  stop();
  if (!enabled()) return;
  if (!lit && was?.view === row.view && performance.now() - left < GAP_MS) {
    // only over a gap: it hasn't gone out yet, and in a large scan the next one takes a moment
    lit = was;
    lightUp(lit.view, lit.hint);
  }
  was = null;
  if (lit) void ask();
  else later(ms);
}

/** It has left that row (or, without one, whatever it is on), or the row has gone. */
export function pointAway(row?: Row): void {
  if (!on || (row && on !== row)) return;
  on = null;
  asked++;
  stop();
  if (lit) [was, left] = [lit, performance.now()];
  out();
}
function out(): void {
  if (lit) lightUp(lit.view, null);
  lit = null;
}

/** The list has been read again: is it still what is lit? */
export function pointChanged(row: Row): void {
  if (on === row && what && JSON.stringify(row.stands) !== what) later(0);
}

function paramsOf(viewId: string, s: Stands): ViewLitParams {
  // the classes themselves by their id; what is in them is known to the filter
  const within = s.cls?.includes("/") ? `:class:${s.cls}` : null;
  return {
    view_id: viewId,
    nodes: s.nodes ? [...s.nodes] : null,
    paths: s.paths ? [...s.paths] : null,
    generation: s.nodes ? (s.generation ?? get().views[viewId]?.info?.generation ?? null) : null,
    class_id: s.cls && !within ? s.cls : null,
    filter: s.filter ?? within,
    syntax: s.syntax ?? "skf",
    tag: s.tag ?? null,
    special: s.special ?? "",
    // (a backend that doesn't know it refuses: nothing is lit then, rather than the whole folder)
    ...(s.purpose ? { purpose: s.purpose } : {}),
  };
}

async function ask(): Promise<void> {
  const row = on;
  const s = row?.stands;
  if (!row || !enabled()) return;
  const me = ++asked;
  seq = seqOf(row.view);
  what = JSON.stringify(s ?? null);
  // (refused where the tree has been numbered anew since the list was read: it is read again soon)
  const r = !s ? null : s.keys || s.change ? known(row.view, s) : await call("view.lit", paramsOf(row.view, s)).catch(() => null);
  if (me !== asked) return;
  failed = r || !s ? 0 : failed + 1;
  if (r && s) {
    lit = { row, view: row.view, hint: hintOf(row.view, r, s) };
    lightUp(row.view, lit.hint);
  } else if (!s || lit?.row !== row) out(); // (its own light stays a moment: the picture sees to that)
  // another picture came meanwhile; or no answer, and the pointer is still there
  if (seqOf(row.view) !== seq || (failed && failed < TRIES)) later(AGAIN_MS);
}

/** Blocks that are known need no answer. */
function known(viewId: string, s: Stands): ViewLit {
  const v = get().views[viewId];
  const generation = s.generation ?? v?.info?.generation ?? 0;
  const nodes = s.change && v?.frame ? changed(v.frame, s.change) : [...(s.keys ?? [])];
  return { generation, nodes, inside: [], levels: 0, outside: 0, missing: 0, total: nodes.length, seen: nodes.length, hidden: 0 };
}

function hintOf(viewId: string, r: ViewLit, s: Stands): Hint {
  let nodes = r.nodes.filter((k) => !s.was?.includes(k));
  let inside: HintPart[] = r.inside.map((i) => ({ node: i.key, part: i.part, label: i.name ? partLabel(i, r.levels) : undefined }));
  for (const node of s.was ?? []) if (r.nodes.includes(node)) inside.push({ node, part: null });
  if (s.some && r.total > 0) {
    // the places were looked for: of what they take only that much is meant
    const f = get().views[viewId]?.frame;
    const of = s.some.size / r.total;
    const label = `${s.some.name} · ${fmtSize(s.some.size)}`;
    inside = [...nodes.map((node) => ({ node, part: f && f.rowOf(node) < 0 ? null : of, label })), ...inside.map((i) => ({ node: i.node, part: i.part! * of, label }))];
    nodes = [];
  }
  return { generation: r.generation, nodes, inside, special: s.special, color: s.color, says: nowhere(viewId, r) ?? s.short };
}

/** The blocks with a change of their own: the ones the others are drawn in say it by these. */
function changed(f: VisualFrame, what: Change): number[] {
  const holds = new Uint8Array(f.count);
  for (let i = 0; i < f.count; i++) if (f.parent[i]! >= 0) holds[f.parent[i]!] = 1;
  const is = (i: number): boolean => {
    const [d, s] = [Number(f.delta?.[i] ?? 0), f.dstat?.[i] ?? DStat.SAME];
    if (what === "moved") return isMoved(s);
    if (what === "new") return s === DStat.NEW;
    return !isMoved(s) && (what === "grow" ? d > 0 : d < 0);
  };
  return Array.from(f.key).filter((_, i) => !holds[i] && is(i));
}

/** Never just nothing: why no block is lit. */
function nowhere(viewId: string, r: ViewLit): string | undefined {
  if (r.nodes.length || r.inside.length || r.seen) return undefined;
  if (r.outside) return t("不在现在放大的这个文件夹里");
  if (r.hidden) return leftOut(viewId);
  return r.total ? t("一共 {size}，在图上每一块里都太少，没有标出来", { size: fmtSize(r.total) }) : t("这幅图里没有");
}

// another picture: what stands there now?
subscribe((s) => {
  if (!on || timer !== undefined) return;
  const v = s.views[on.view];
  if (!v) pointAway();
  else if (lit && v.frame && v.frame.info.seq !== seq) later(AGAIN_MS);
});
