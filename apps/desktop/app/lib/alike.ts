// One thing in several places of a page: a row of a legend, its piece of the bar, the same class on
// the next volume. The pointer on one of them leaves them as they are and dims the others
// (「本机磁盘」, UI-VZ-38). Only looks: nothing is asked for, nothing changes.

import { inject, type InjectionKey, provide, type Ref, ref } from "vue";

/** The row that stands for all the small ones. */
export const REST = "_rest";

export interface Alike {
  hot: Ref<string | null>;
  /** what REST stands for */
  rest: Ref<ReadonlySet<string>>;
  /** for `v-bind`, on each of its places */
  of(key: string): { class: { dim: boolean }; onMouseenter(): void; onMouseleave(): void };
}

export function alike(rest: Ref<ReadonlySet<string>> = ref(new Set<string>())): Alike {
  const hot = ref<string | null>(null);
  const same = (a: string, b: string): boolean => a === b || (a === REST && rest.value.has(b)) || (b === REST && rest.value.has(a));
  return {
    hot,
    rest,
    of: (key) => ({ class: { dim: hot.value !== null && !same(hot.value, key) }, onMouseenter: () => void (hot.value = key), onMouseleave: () => void (hot.value === key && (hot.value = null)) }),
  };
}

const KEY: InjectionKey<Alike> = Symbol("alike");
/** For the parts of a page that show the same things. */
export const provideAlike = (a: Alike): void => provide(KEY, a);
export const useAlike = (): Alike => inject(KEY, () => alike(), true);
