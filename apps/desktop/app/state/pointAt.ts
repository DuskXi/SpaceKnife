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
import { fmtSize } from "@/lib/format";
import { t } from "@/lib/i18n";
import { call } from "@/state/actions";
import { lightUp } from "@/state/marks";
import { get, type Hint, setting, subscribe } from "@/state/store";
import { partLabel } from "@/visual/inside";

export const POINT_KEY = "appearance.point_lights";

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
  /** files and folders, or where to look; `generation` they were read in */
  nodes?: readonly number[];
  generation?: number | null;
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
}

let on: Row | null = null;
/** the row that is lit, and the view it is lit in: the last one, till the next is known */
let lit: { row: Row; view: string } | null = null;
let left = -GAP_MS;
/** the last thing asked; the answer to anything before it is of no use */
let asked = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
/** the picture that was asked about, and what about the row (nothing yet: "") */
let seq = -1;
let what = "";

const enabled = (): boolean => setting(get(), POINT_KEY, true);
const seqOf = (viewId: string): number => get().views[viewId]?.frame?.info.seq ?? -1;

function later(ms: number): void {
  clearTimeout(timer);
  timer = setTimeout(() => ((timer = undefined), void ask()), ms);
}
const stop = () => (clearTimeout(timer), (timer = undefined));

/** The pointer or the keyboard is on a row. */
export function pointAt(row: Row): void {
  if (on === row) return;
  if (lit && lit.view !== row.view) out();
  on = row;
  what = "";
  stop();
  if (!enabled()) return;
  if (lit || performance.now() - left < GAP_MS) void ask();
  else later(PASS_MS);
}

/** It has left that row (or, without one, whatever it is on), or the row has gone. */
export function pointAway(row?: Row): void {
  if (!on || (row && on !== row)) return;
  on = null;
  asked++;
  stop();
  if (lit) left = performance.now();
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
    generation: s.nodes ? (s.generation ?? get().views[viewId]?.info?.generation ?? null) : null,
    class_id: s.cls && !within ? s.cls : null,
    filter: s.filter ?? within,
    syntax: s.syntax ?? "skf",
    tag: s.tag ?? null,
    special: s.special ?? "",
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
  const r = s ? await call("view.lit", paramsOf(row.view, s)).catch(() => null) : null;
  if (me !== asked) return;
  if (r && s) {
    lit = { row, view: row.view };
    lightUp(row.view, hintOf(r, s));
  } else if (!s || lit?.row !== row) out(); // (its own light stays a moment: the picture sees to that)
  if (seqOf(row.view) !== seq) later(AGAIN_MS); // another picture came meanwhile
}

function hintOf(r: ViewLit, s: Stands): Hint {
  const inside = r.inside.map((i) => ({ node: i.key, part: i.part, label: i.name ? partLabel(i, r.levels) : undefined }));
  return { generation: r.generation, nodes: r.nodes, inside, special: s.special, color: s.color, says: nowhere(r) };
}

/** Never just nothing: why no block is lit. */
function nowhere(r: ViewLit): string | undefined {
  if (r.nodes.length || r.inside.length || r.seen) return undefined;
  if (r.outside) return t("不在现在放大的这个文件夹里");
  return r.total ? t("一共 {size}，在图上每一块里都太少，没有标出来", { size: fmtSize(r.total) }) : t("这幅图里没有");
}

// another picture: what stands there now?
subscribe((s) => {
  if (!on || timer !== undefined) return;
  const v = s.views[on.view];
  if (!v) pointAway();
  else if (lit && v.frame && v.frame.info.seq !== seq) later(AGAIN_MS);
});
