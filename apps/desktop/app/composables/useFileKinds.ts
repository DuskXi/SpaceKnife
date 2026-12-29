// What files are in the class tree (ClassTree nodes), down to the language or format, for lists of
// files beside the picture: from the picture where it draws the file, else asked for once
// (tree.node).

import { computed, type ComputedRef, shallowReactive, watchEffect } from "vue";

import { type ClassTree, NONE } from "@/lib/classTree";
import { call } from "@/state/actions";
import { useApp } from "@/state/store";
import { Kind } from "@/visual/frame";
import type { VisualFrame } from "@/visual/types";

const known = shallowReactive(new Map<string, number>());
const KEPT = 2000;

/** The kind of a file that the picture draws as a block of its own; NONE: it doesn't. */
export function kindInPicture(f: VisualFrame | null | undefined, node: number, tree: ClassTree): number {
  if (!f?.kinds || f.info.class_tree !== tree.version) return NONE;
  const row = f.rowOf(node);
  return row >= 0 && f.node[row] === node && f.kind[row] === Kind.FILE ? tree.node(3, f.kinds.detail[row]!) : NONE;
}

/** The kind of each of `nodes`; NONE where not known (yet). */
export function useFileKinds(viewId: () => string, at: () => { scanId: string | null | undefined; generation: number; nodes: readonly number[] }): ComputedRef<number[]> {
  const tree = useApp((s) => s.classTree);
  const frame = useApp((s) => s.views[viewId()]?.frame ?? null);
  const online = useApp((s) => s.conn === "ready");
  const keyOf = (t: ClassTree, scan: string, generation: number, node: number) => `${scan} ${generation} ${t.version} ${node}`;
  const drawn = (t: ClassTree, generation: number, node: number) => (frame.value?.info.generation === generation ? kindInPicture(frame.value, node, t) : NONE);
  watchEffect(() => {
    const { scanId, generation, nodes } = at();
    const t = tree.value;
    if (!t || !scanId || !online.value) return;
    for (const node of nodes) {
      const key = keyOf(t, scanId, generation, node);
      if (node < 0 || known.has(key) || drawn(t, generation, node) !== NONE) continue;
      if (known.size > KEPT) known.clear();
      known.set(key, NONE); // on its way
      void call("tree.node", { scan_id: scanId, node })
        .then((r) => r.class_at?.version === t.version && known.set(key, t.node(3, r.class_at.detail.index)))
        .catch(() => undefined); // gone, or renumbered: its class's colour does
    }
  });
  return computed(() => {
    const { scanId, generation, nodes } = at();
    const t = tree.value;
    return nodes.map((n) => {
      if (!t || !scanId) return NONE;
      const here = drawn(t, generation, n);
      return here !== NONE ? here : (known.get(keyOf(t, scanId, generation, n)) ?? NONE);
    });
  });
}
