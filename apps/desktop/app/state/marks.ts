// What is marked in the pictures (visual/marks.ts draws it): the light marks of something the
// pointer is on elsewhere, and the end of what a plugin pointed out.

import { get, type Hint, patchView, set } from "@/state/store";

/** Lights the blocks of `what` in a view until something else, or null, comes: for as long as the
 *  pointer is on a row of a chart, a class, a folder in a list. Call it at every row; between two
 *  rows null is fine, the picture waits a moment before it goes back. Null also when the pointer
 *  leaves the list or the list goes away (its panel closes): nothing else ends it. What a plugin
 *  has marked there stays, under it. Nothing is lit for nodes of another numbering than the
 *  picture's, nor for one that has no block of its own there (`frame.rowOf(node) < 0`: hand over
 *  the folder it is in).
 *
 *    lightUp(viewId, { generation, nodes: [12, 40] });   // these folders and files
 *    lightUp(viewId, { cls: "video", node: 0 });         // a class, within a node (0: everywhere)
 *    lightUp(viewId, { cls: "video", node: 0, color: "#E07A1F" });  // the bands in the row's colour
 *    lightUp(viewId, null);
 */
export function lightUp(viewId: string, what: Hint | null): void {
  if (what || get().views[viewId]?.hint) patchView(viewId, { hint: what ?? undefined });
}

/** What a plugin marked goes out. Words that stood beside the marks were read there: the line above
 *  the picture doesn't say them again. */
export function dismissMarks(): void {
  for (const [id, v] of Object.entries(get().views)) {
    if (!v.marks) continue;
    if (v.noted) set((s) => (s.moved ? { moved: { ...s.moved, note: "" } } : {}));
    patchView(id, { marks: undefined, noted: undefined });
  }
}
