// What a plugin marked stays marked while the disk goes on changing (docs/plugins.md, section 5.2).
// The marks are places. The numbers a picture has for them are others after its folder has been read
// again, all of them after the tree has been numbered anew; so with every picture in which one of them
// isn't found, or that is of another numbering, they are asked for again by their paths. Till that is
// known the host goes on drawing them where they were (components/visual/Host.vue). A place that isn't
// there any more, asked twice, loses its mark; the others keep theirs, and their numbers.

import type { NodeInfo } from "@/protocol/generated";
import { call } from "@/state/actions";
import { get, patchView, type Pointed, subscribe } from "@/state/store";
import { Kind } from "@/visual/frame";
import { hitOfKey } from "@/visual/hover";
import { HIT_NONE, type VisualFrame } from "@/visual/types";

/** Not there any more. */
export const GONE = -1;
/** Its number isn't known just now. */
export const LOST = -2;
/** The names and sizes are read again this often at most, while pictures come. */
export const FRESH_MS = 500;
/** What didn't settle with one picture is asked again after this long, if no other picture comes. */
export const AGAIN_MS = 300;

interface Follows {
  places: readonly string[];
  /** the picture it was last asked for, and when */
  seq: number;
  at: number;
  asking: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** how often in a row each place wasn't there, and the number it was last said to have */
  missed: number[];
  said: number[];
}
const follows = new Map<string, Follows>();

const drawn = (f: VisualFrame, node: number): boolean => hitOfKey(f, node) !== HIT_NONE;

/** One of the marks has to be in the picture and isn't: it has another number now. */
export const lost = (f: VisualFrame, m: Pointed): boolean => m.nodes.some((n, i) => n === LOST || (n >= 0 && !m.away?.[i] && !drawn(f, n)));

function check(viewId: string): void {
  const v = get().views[viewId];
  const m = v?.marks;
  let w = follows.get(viewId);
  if (w && w.places !== m?.places) {
    clearTimeout(w.timer);
    follows.delete(viewId);
    w = undefined;
  }
  const f = v?.frame;
  if (!m || !f) return;
  if (!w) follows.set(viewId, (w = { places: m.places, seq: NaN, at: -FRESH_MS, asking: false, timer: undefined, missed: m.places.map(() => 0), said: [] }));
  if (m.away?.some((a, i) => a && drawn(f, m.nodes[i]!))) return patchView(viewId, { marks: { ...m, away: m.away.map((a, i) => a && !drawn(f, m.nodes[i]!)) } });
  if (w.asking) return; // (looked at again when the answer is there)
  const now = performance.now();
  const urgent = m.generation !== f.info.generation || lost(f, m);
  if (f.info.seq !== w.seq) later(viewId, w, urgent ? 0 : w.at + FRESH_MS - now);
  else if (urgent || w.missed.some((n) => n === 1)) later(viewId, w, w.at + AGAIN_MS - now);
}

function later(viewId: string, w: Follows, ms: number): void {
  clearTimeout(w.timer);
  w.timer = undefined;
  if (ms <= 0) void ask(viewId, w);
  else w.timer = setTimeout(() => void ask(viewId, w), ms);
}

async function ask(viewId: string, w: Follows): Promise<void> {
  const v = get().views[viewId];
  if (!v?.frame || v.marks?.places !== w.places) return;
  Object.assign(w, { asking: true, seq: v.frame.info.seq, at: performance.now(), timer: undefined });
  const scan_id = v.state.scan_id;
  const found = await Promise.all(w.places.map((path) => call("tree.find", { scan_id, path }).then((r) => r.node).catch(() => undefined)));
  w.asking = false;
  const now = get().views[viewId];
  if (follows.get(viewId) !== w || !now?.frame || now.marks?.places !== w.places) return;
  const next = settle(now.marks, now.frame, found, w);
  if (next) patchView(viewId, { marks: next }); // (and that is looked at in turn)
  else check(viewId);
}

/** The marks with what was found; null: just as they are. `undefined`: no answer. */
function settle(m: Pointed, f: VisualFrame, found: readonly (NodeInfo | null | undefined)[], w: Follows): Pointed | null {
  const same = m.generation === f.info.generation;
  const nodes: number[] = [];
  const away: boolean[] = [];
  const about: ({ name: string; size: number } | null)[] = [];
  found.forEach((r, i) => {
    const was = m.nodes[i]!;
    // (said twice, with a picture or some time between: so it is, whatever the block is called)
    const known = r && (fits(f, r) || w.said[i] === r.id) ? r : undefined;
    w.said[i] = r?.id ?? GONE;
    w.missed[i] = r === null ? w.missed[i]! + 1 : 0;
    if (r === null && w.missed[i]! > 1) nodes[i] = GONE;
    else nodes[i] = known ? known.id : was === GONE || same ? was : LOST;
    // the same number and still no block: it has none here. (Another one: of the picture to come.)
    away[i] = !!known && !drawn(f, known.id) && (m.away?.[i] === true || (same && known.id === was));
    about[i] = r ? { name: r.name || m.places[i]!, size: r.alloc } : nodes[i] === GONE ? null : (m.about?.[i] ?? null);
  });
  const next: Pointed = { ...m, generation: f.info.generation, nodes, away, about };
  return JSON.stringify([next.generation, nodes, away, about]) === JSON.stringify([m.generation, m.nodes, m.away, m.about]) ? null : next;
}

/** The tree is ahead of the picture at times: a number of the one can be something else in the other. */
function fits(f: VisualFrame, n: NodeInfo): boolean {
  const row = hitOfKey(f, n.id);
  if (row < 0) return true;
  const name = f.names[row];
  return name ? name === n.name : (f.kind[row] === Kind.FILE) === (n.kind !== "dir");
}

subscribe((s, prev) => {
  if (s.views === prev.views) return;
  for (const id of follows.keys()) if (!s.views[id]?.marks) check(id);
  for (const [id, v] of Object.entries(s.views)) if (v.marks && (v.marks !== prev.views[id]?.marks || v.frame !== prev.views[id]?.frame)) check(id);
});
