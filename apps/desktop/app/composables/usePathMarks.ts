// The known places paths lead through (path.marks), asked for once per item and numbering of the
// tree. Several components that ask in the same moment share a request.

import { computed, type ComputedRef, shallowReactive, watchEffect } from "vue";

import type { PathMarks } from "@/protocol/generated";
import { call } from "@/state/actions";
import { showsKnown } from "@/state/known";
import { useApp } from "@/state/store";

const known = shallowReactive(new Map<string, PathMarks | null>());
const KEPT = 2000;
let asked = new Map<string, { generation: number; nodes: Set<number> }>();
let off = false; // a backend without them

const keyOf = (scan: string, generation: number, node: number) => `${scan} ${generation} ${node}`;

function send(): void {
  const all = asked;
  asked = new Map();
  for (const [scan, { generation, nodes }] of all)
    void call("path.marks", { scan_id: scan, nodes: [...nodes] })
      .then((r) => {
        if (known.size > KEPT) known.clear();
        // renumbered in between: these are other items' (asked again with the next frame)
        if (r.generation === generation) r.marks.forEach((m) => m.node !== null && known.set(keyOf(scan, generation, m.node), m));
      })
      .catch((e: unknown) => {
        off ||= (e as { code?: number }).code === -32601;
        for (const n of nodes) known.delete(keyOf(scan, generation, n)); // may be asked for again
      });
}

/** The known places of the paths of `nodes`, null where not known (yet). */
export function usePathMarks(at: () => { scanId: string | undefined; generation: number; nodes: readonly number[] }): ComputedRef<(PathMarks | null)[]> {
  const on = useApp((s) => showsKnown(s) && s.conn === "ready");
  watchEffect(() => {
    const { scanId, generation, nodes } = at();
    if (!scanId || !on.value || off) return;
    for (const n of nodes) {
      const key = keyOf(scanId, generation, n);
      if (n < 0 || known.has(key)) continue;
      known.set(key, null); // on its way
      if (!asked.size) queueMicrotask(send);
      const a = asked.get(scanId);
      if (a) a.nodes.add(n);
      else asked.set(scanId, { generation, nodes: new Set([n]) });
    }
  });
  return computed(() => {
    const { scanId, generation, nodes } = at();
    return nodes.map((n) => (scanId && on.value ? (known.get(keyOf(scanId, generation, n)) ?? null) : null));
  });
}
