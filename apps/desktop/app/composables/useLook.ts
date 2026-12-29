// What a folder looks like (tree.look), for the hover card and the details: asked for once the user
// has stayed on it, the last question of a moment only, answers kept for as long as the tree is
// numbered the same and nothing changed in the folder.

import { onScopeDispose, type ShallowRef, shallowRef, watch } from "vue";

import type { TreeLookResult } from "@/protocol/generated";
import { cancellable } from "@/state/actions";
import { useApp } from "@/state/store";

const KEPT = 200;
const known = new Map<string, TreeLookResult>();

/** `at`: the folder and what it holds now (null: none); `wait`: ms before it is asked about. */
export function useLook(at: () => { scanId: string; node: number; generation: number; bytes: number; files: number } | null, wait = 0): ShallowRef<TreeLookResult | null> {
  const look = shallowRef<TreeLookResult | null>(null);
  // (the answer says what the parts are in the class tree)
  const tree = useApp((s) => s.classTree?.version ?? 0);
  let of = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let job: { cancel(): void } | null = null;
  const stop = () => (clearTimeout(timer), job?.cancel(), (job = null));
  watch(
    () => {
      const a = at();
      return a ? `${a.scanId} ${a.generation} ${a.node}|${a.bytes} ${a.files} ${tree.value}` : "";
    },
    (key) => {
      stop();
      const [who, a] = [key.split("|")[0]!, at()];
      // the same folder with other contents: what is known of it stays until the answer comes
      if (who !== of || !a) look.value = null;
      of = who;
      if (!a) return;
      const had = known.get(key);
      if (had) return void (look.value = had);
      timer = setTimeout(() => {
        const j = cancellable("tree.look", { scan_id: a.scanId, node: a.node });
        job = j;
        j.promise
          .then((r) => {
            if (!r) return;
            if (known.size > KEPT) known.clear();
            known.set(key, r);
            if (of === who) look.value = r;
          })
          .catch(() => undefined); // a backend without it, a folder that is gone: nothing is said
      }, wait);
    },
    { immediate: true },
  );
  onScopeDispose(stop);
  return look;
}
