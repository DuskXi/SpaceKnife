// The places the program knows (docs/class-tree-and-places.md, section 3) in a view's picture: which
// folders are lit (visual/known.ts). What a frame knows comes with it; what is known of a path comes
// with the path (lib/knownPath.ts).

import { isLit } from "@/lib/knownPath";
import { type AppState, get, setting } from "@/state/store";
import { type KnownRow, type KnownRows, knownRows } from "@/visual/known";
import type { VisualFrame } from "@/visual/types";

export const KNOWN_KEY = "appearance.known_places";
export const showsKnown = (s: AppState = get()): boolean => setting(s, KNOWN_KEY, true);

const made = new WeakMap<VisualFrame, KnownRows>();
/** What was lit in a view's last picture, to tell what is new in this one. */
const before = new Map<string, { generation: number; places: Set<string> }>();

/** The lit folders of a view's picture; null: none. A place is new when the last picture of the
 * same numbering didn't have it. */
export function knownFor(viewId: string, f: VisualFrame, s: AppState = get()): KnownRows | null {
  if (!f.places || f.delta || !showsKnown(s)) return null;
  let rows = made.get(f);
  if (!rows) {
    const last = before.get(viewId);
    const places = new Set<string>();
    const names = new Map<number, Pick<KnownRow, "name" | "part" | "fresh">>();
    for (let i = 0; i < f.count; i++) {
      const p = f.places.of[i] ? f.info.known[f.places.of[i]! - 1] : undefined;
      if (!p || p.sure !== "known" || !isLit(p)) continue;
      const key = `${p.id} ${p.first}`;
      places.add(key);
      names.set(i, { name: p.name, part: f.places.part[i]! & 1 ? "whole" : "link", fresh: !last || (last.generation === f.info.generation && !last.places.has(key)) });
    }
    before.delete(viewId);
    before.set(viewId, { generation: f.info.generation, places });
    if (before.size > 32) before.delete(before.keys().next().value!); // views long closed
    made.set(f, (rows = knownRows(f, names)));
  }
  return rows.size ? rows : null;
}
