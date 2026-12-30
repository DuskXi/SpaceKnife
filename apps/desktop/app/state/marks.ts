// What is marked in the pictures (visual/marks.ts draws it): the light marks of something the
// pointer is on elsewhere, and the end of what a plugin pointed out.

import { get, type Hint, patchView, set } from "@/state/store";

/** Lights the blocks of `what` in a view until something else, or null, comes. For a row of the
 *  program's own lists and legends there is `v-point` (state/pointAt.ts), which finds the blocks and
 *  knows when to come and go; this is what it and the plugins' hover draw with. Between two rows null
 *  is fine, the picture waits a moment before it goes back. What a plugin has marked stays, under it.
 *  What has no block of its own there goes into `inside`, with the block it is in.
 *
 *    lightUp(viewId, { generation, nodes: [12, 40], color: "#E07A1F" });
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
