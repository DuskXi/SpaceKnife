// The bytes of each class in the folder a view shows, file by file: the same counting as the 「类别」 page
// of the details (tree.summary), for what stands beside the picture. The picture itself only has whole
// blocks, each in the colour of what most of it is.

import { computed, type MaybeRefOrGetter, type Ref, shallowRef, toValue, watch } from "vue";

import { isRunning } from "@/lib/scanProgress";
import { summaryInterval } from "@/lib/throttle";
import { cancellable } from "@/state/actions";
import { useApp } from "@/state/store";

import { useThrottled } from "./useThrottled";

/** Class id → bytes; null until they are known. Read again as the picture changes, as often as the
 *  details are. */
export function useClassTotals(viewId: MaybeRefOrGetter<string>): Readonly<Ref<ReadonlyMap<string, number> | null>> {
  const view = useApp((s) => s.views[toValue(viewId)]);
  const scanId = computed(() => view.value?.state.scan_id);
  const node = computed(() => view.value?.state.zoom_node ?? null);
  const running = useApp((s) => (scanId.value ? isRunning(s.scans[scanId.value]) : false));
  const items = shallowRef(0);
  const tick = useThrottled(
    () => view.value?.frame?.info.seq ?? 0,
    () => summaryInterval(items.value, running.value),
  );
  const out = shallowRef<ReadonlyMap<string, number> | null>(null);
  watch([scanId, node], () => (out.value = null));
  watch(
    [scanId, node, tick] as const,
    ([scan, n], _old, onCleanup) => {
      if (!scan || n == null || n < 0) return;
      let alive = true;
      const job = cancellable("tree.summary", { scan_id: scan, node: n, top: 0 });
      job.promise
        .then((r) => {
          if (!alive || !r) return;
          items.value = r.node.files + r.node.dirs;
          out.value = new Map(r.classes.map((c) => [c.class_id, c.bytes]));
        })
        .catch(() => undefined); // (the next picture asks again)
      onCleanup(() => {
        alive = false;
        job.cancel();
      });
    },
    { immediate: true },
  );
  return out;
}
