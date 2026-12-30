<!-- What plugins want in the Delete basket, or put there (docs/plugins.md, section 5.4): what the
     user has to look at first and one by one, whatever order the plugin gave; what SpaceKnife knows
     and finds nothing odd about folded together by what it is, with what the rule says of it once: how
     many are folded is the plugin's doing, and some rules say "make sure first". -->
<script setup lang="ts">
import { computed } from "vue";

import ItemFacts from "@/components/plugins/ItemFacts.vue";
import PlaceMark from "@/components/ui/PlaceMark.vue";
import { fmtSize } from "@/lib/format";
import { t } from "@/lib/i18n";
import { hiddenMark } from "@/lib/placeNotes";
import type { ItemFacts as Facts } from "@/protocol/generated";

interface Item {
  path: string;
  alloc: number;
  facts: Facts | null;
  /** folders in it that the user hid from the picture */
  hidden?: number;
}
const props = defineProps<{ items: readonly Item[] }>();

/** Seen just now, the rule for it says that nothing is lost for good, and all of it is in the picture:
 *  nothing the user has to read of each one. */
const now = Date.now() / 1000;
const fine = ({ facts: f, hidden }: Item) => !hidden && !!f?.known && !f.known.keep && !f.known.care && !f.known.doubtful && now - f.as_of < 600;
const rank = ({ facts: f }: Item): number => (f?.known?.keep ? 0 : !f?.known && f?.personal ? 1 : f?.known?.care ? 2 : f?.known?.doubtful ? 3 : f?.known ? 5 : 4);
const doubtful = computed(() => props.items.filter((i) => !fine(i)).sort((a, b) => rank(a) - rank(b) || b.alloc - a.alloc));
const groups = computed(() => {
  const by = new Map<string, Item[]>();
  for (const i of props.items.filter(fine)) by.set(i.facts!.known!.title, [...(by.get(i.facts!.known!.title) ?? []), i]);
  return [...by].map(([title, items]) => ({
    title, items, alloc: items.reduce((n, i) => n + i.alloc, 0),
    // (two rules can have the same title)
    reasons: [...new Set(items.map((i) => i.facts!.known!.reason))].filter(Boolean),
  }));
});
const summary = computed(() => {
  const keep = props.items.filter((i) => i.facts?.known?.keep).length;
  const unknown = props.items.filter((i) => !i.facts?.known).length;
  const personal = props.items.filter((i) => i.facts?.personal && !fine(i)).length;
  const out: string[] = [];
  if (keep) out.push(t("其中 {n} 项，SpaceKnife 的规则说不要删。", { n: keep }));
  const care = props.items.filter((i) => i.facts?.known?.care).length;
  if (care) out.push(t("其中 {n} 项直接删会丢东西，或者弄坏程序。", { n: care }));
  if (unknown) out.push(t("其中 {n} 项 SpaceKnife 不认得。", { n: unknown }));
  if (personal) out.push(t("有 {n} 项里面文档、图片、视频多。", { n: personal }));
  return out.join(" ");
});
</script>

<template>
  <p v-if="summary && items.length > 1" class="warn-text">{{ summary }}</p>
  <ul v-if="doubtful.length" class="plugin-question-list">
    <li v-for="i in doubtful" :key="i.path">
      <span class="plugin-question-item">
        <span class="mono">{{ i.path }}</span>
        <span class="mono">{{ fmtSize(i.alloc) }}</span>
      </span>
      <PlaceMark v-if="i.hidden" :mark="hiddenMark(i.hidden)" :size="12" />
      <slot :item="i" />
      <ItemFacts v-if="i.facts" :facts="i.facts" of-plugin />
    </li>
  </ul>
  <template v-for="g in groups" :key="g.title">
    <details class="plugin-question-group" :open="items.length <= 3">
      <summary>{{ t("{n} 项是「{title}」（{size}）", { n: g.items.length, title: g.title, size: fmtSize(g.alloc) }) }}</summary>
      <ul class="plugin-question-list">
        <li v-for="i in g.items" :key="i.path">
          <span class="plugin-question-item">
            <span class="mono">{{ i.path }}</span>
            <span class="mono">{{ fmtSize(i.alloc) }}</span>
          </span>
          <slot :item="i" />
          <ItemFacts :facts="i.facts!" of-plugin />
        </li>
      </ul>
    </details>
    <!-- while it is folded (app.css): unfolded, every item says it -->
    <div v-if="g.reasons.length" class="plugin-question-why muted">
      <span v-for="r in g.reasons" :key="r">{{ r }}</span>
    </div>
  </template>
</template>
