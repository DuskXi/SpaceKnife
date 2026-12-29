// The other way round of state/pointAt.ts (UI-VZ-38): the pointer is on a block of the picture, and
// the row of a list that stands for it is pointed out. Rows are what `v-point` made them; the ones
// that fit best in each list are marked (`data-under`). A list is never scrolled for that: where the
// row is out of sight, its edge says which way it is (components/shell/EdgeHints.vue).

import { shallowRef } from "vue";

import { call } from "@/state/actions";
import type { Row, Stands } from "@/state/pointAt";
import { get, setting } from "@/state/store";
import { Kind } from "@/visual/frame";
import { foldedClass } from "@/visual/kinds";
import type { VisualFrame } from "@/visual/types";

const TAG_COLORS = ["", "red", "yellow", "green", "blue"];
/** Like the rows themselves: passing over the picture points out nothing. */
const PASS_MS = 80;

/** What the pointer is on. */
export interface Under {
  view: string;
  frame: VisualFrame;
  row: number;
  /** its path, once some row goes by paths and it has been asked for; of a merged block its folder's */
  path?: string;
}

/** Where a list goes on out of sight with the row that is meant. */
export interface Edge {
  /** of the list, in the window */
  box: { left: number; top: number; width: number; bottom: number };
  up: boolean;
  name: string;
  color?: string;
}
export const edges = shallowRef<readonly Edge[]>([]);

// ------------------------------------------------------------------ which rows

/** The rows of the picture from the one the pointer is on outwards. */
function* outwards(f: VisualFrame, row: number): Generator<number> {
  for (let r = row; r >= 0; r = f.parent[r]!) yield r;
}

const classOf = (f: VisualFrame, row: number): string | undefined => {
  const folded = foldedClass(f, row);
  return get().vocab?.classes[folded < 0 ? f.cls[row]! : folded]?.id;
};

/** How well what a row stands for fits what the pointer is on: 0 not at all, more is more exactly. */
export function fits(s: Stands, u: Under): number {
  const { frame: f, row } = u;
  if (s.change || s.special || s.filter || s.purpose) return 0; // (half of the picture, or not known here)
  if (s.tag) return TAG_COLORS[f.tag[row]!] === s.tag ? 1 : 0;
  if (s.cls) {
    const scope = s.nodes?.[0];
    if (scope !== undefined && !f.info.breadcrumb.some((c) => c.key === scope) && ![...outwards(f, row)].some((r) => f.node[r] === scope)) return 0;
    if (classOf(f, row) === s.cls) return 1;
    const kinds = f.shades;
    const at = kinds?.node(row) ?? -1;
    if (!kinds || at < 0) return 0;
    const level = ([3, 2, 1] as const).find((l) => kinds.tree.at(kinds.tree.up(at, l))?.id === s.cls);
    return level ?? 0;
  }
  if (s.paths) {
    if (!u.path) return 0;
    const merged = f.kind[row] === Kind.SMALL || f.kind[row] === Kind.MORE;
    const same = (p: string) => p.replace(/[\\/]+$/, "").toLowerCase();
    const mine = same(u.path);
    const best = s.paths.map(same).filter((p) => (s.some ? merged && mine === p : mine === p ? !merged : mine.startsWith(p) && /[\\/]/.test(mine[p.length]!)));
    return s.paths.length > 1 ? 0 : Math.max(0, ...best.map((p) => p.length));
  }
  let near = 1000;
  for (const r of outwards(f, row)) {
    if (s.keys ? s.keys.includes(f.key[r]!) : f.node[r]! >= 0 && !!s.nodes?.includes(f.node[r]!)) return near;
    near--;
  }
  return 0;
}

// ------------------------------------------------------------------ the rows there are

const listed = new Map<HTMLElement, Row>();
/** Lists that have more rows than elements say themselves where one is. */
const long = new Set<(u: Under) => Edge | null>();

let now: Under | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let marked = new Set<HTMLElement>();

export function addRow(el: HTMLElement, row: Row): void {
  listed.set(el, row);
}
export function dropRow(el: HTMLElement): void {
  listed.delete(el);
  marked.delete(el);
}
export function addLongList(find: (u: Under) => Edge | null): () => void {
  long.add(find);
  return () => void long.delete(find);
}

/** The list an element is in: what scrolls around it. */
function scroller(el: HTMLElement): HTMLElement {
  for (let e = el.parentElement; e; e = e.parentElement) if (/auto|scroll/.test(getComputedStyle(e).overflowY)) return e;
  return document.documentElement;
}

function show(): void {
  const u = now;
  const next = new Set<HTMLElement>();
  const out: Edge[] = [];
  if (u) {
    // of each list the best of its classes, of its places, of its tags
    const best = new Map<HTMLElement, Map<string, { score: number; els: HTMLElement[] }>>();
    for (const [el, row] of listed) {
      if (!row.name || !row.stands || row.view !== u.view) continue;
      const score = fits(row.stands, u);
      if (!score || !el.getBoundingClientRect().width) continue; // (or folded away)
      const list = scroller(el);
      const kind = row.stands.cls ? "class" : row.stands.tag ? "tag" : "place";
      const of = best.get(list) ?? new Map();
      best.set(list, of);
      const b = of.get(kind);
      if (!b || score > b.score) of.set(kind, { score, els: [el] });
      else if (score === b.score) b.els.push(el);
    }
    for (const [list, kinds] of best) {
      const box = list.getBoundingClientRect();
      const said = new Set<boolean>();
      for (const { els } of kinds.values()) {
        for (const el of els) next.add(el);
        // (several are the same thing: the nearest)
        const seen = els.map((el) => ({ el, r: el.getBoundingClientRect() }));
        if (list === document.documentElement || seen.some(({ r }) => r.bottom > box.top + 6 && r.top < box.bottom - 6)) continue;
        const { el, r } = seen[0]!;
        const row = listed.get(el)!;
        const up = r.top < box.top;
        if (said.has(up)) continue; // one at an edge is enough
        said.add(up);
        out.push({ box, up, name: row.name!, color: row.stands?.color });
      }
    }
    for (const find of long) {
      const e = find(u);
      if (e) out.push(e);
    }
  }
  for (const el of marked) if (!next.has(el)) el.removeAttribute("data-under");
  for (const el of next) el.setAttribute("data-under", "");
  marked = next;
  if (out.length || edges.value.length) edges.value = out;
}

/** Rows that go by paths: the block's is asked for, once per block. */
async function withPath(u: Under): Promise<void> {
  const scan_id = get().views[u.view]?.state.scan_id;
  const own = u.frame.node[u.row]!;
  const node = own >= 0 ? own : u.frame.parent[u.row]! >= 0 ? u.frame.node[u.frame.parent[u.row]!]! : (get().views[u.view]?.state.zoom_node ?? -1);
  if (!scan_id || node < 0 || ![...listed.values()].some((r) => r.stands?.paths && r.view === u.view)) return;
  const r = await call("tree.node", { scan_id, node }).catch(() => null);
  if (!r || now !== u) return;
  u.path = r.path;
  show();
}

function point(u: Under | null): void {
  now = u;
  show();
  if (u) void withPath(u);
}

/** The pointer is on this row of a view's picture; no frame: on none. */
export function underPointer(view: string, frame: VisualFrame | null, row: number): void {
  clearTimeout(timer);
  if (!frame || row < 0) {
    if (now?.view === view) point(null);
    return;
  }
  if (!setting(get(), "appearance.point_lights", true)) return;
  const u: Under = { view, frame, row };
  if (now) point(u);
  else timer = setTimeout(() => point(u), PASS_MS);
}

/** The rows have changed under a still pointer (another page of the panel, a list read again). */
let again = false;
export function rowsChanged(): void {
  if (!now || again) return;
  again = true;
  queueMicrotask(() => {
    again = false;
    if (now) show();
  });
}
