<!-- What plugins want in the Delete basket, or put there (docs/plugins.md, section 5.4): what the
     user has to look at first and one by one, whatever order the plugin gave; what SpaceKnife knows
     and finds nothing odd about folded together by what it is. -->
<script setup lang="ts">
import { computed } from "vue";

import ItemFacts from "@/components/plugins/ItemFacts.vue";
import { fmtSize } from "@/lib/format";
import { t } from "@/lib/i18n";
import type { ItemFacts as Facts } from "@/protocol/generated";

interface Item {
  path: string;
  alloc: number;
  facts: Facts | null;
}
const props = defineProps<{ items: readonly Item[] }>();

const fine = (i: Item) => !!i.facts?.known && !i.facts.known.keep && !i.facts.known.doubtful;
const rank = ({ facts: f }: Item): number => (f?.known?.keep ? 0 : !f?.known && f?.personal ? 1 : f?.known?.doubtful ? 2 : 3);
const doubtful = computed(() => props.items.filter((i) => !fine(i)).sort((a, b) => rank(a) - rank(b) || b.alloc - a.alloc));
const groups = computed(() => {
  const by = new Map<string, Item[]>();
  for (const i of props.items.filter(fine)) by.set(i.facts!.known!.title, [...(by.get(i.facts!.known!.title) ?? []), i]);
  return [...by].map(([title, items]) => ({ title, items, alloc: items.reduce((n, i) => n + i.alloc, 0) }));
});
const summary = computed(() => {
  const keep = props.items.filter((i) => i.facts?.known?.keep).length;
  const unknown = props.items.filter((i) => !i.facts?.known).length;
  const personal = props.items.filter((i) => i.facts?.personal && !fine(i)).length;
  const out: string[] = [];
  if (keep) out.push(t("其中 {n} 项，SpaceKnife 的规则说不要删。", { n: keep }));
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
      <slot :item="i" />
      <ItemFacts v-if="i.facts" :facts="i.facts" of-plugin />
    </li>
  </ul>
  <details v-for="g in groups" :key="g.title" class="plugin-question-group" :open="items.length <= 3">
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
</template>
