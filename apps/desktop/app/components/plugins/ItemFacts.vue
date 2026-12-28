<!-- What SpaceKnife itself knows of a file or folder that may be deleted (docs/plugins.md, section
     5.4): how many files, when they last changed, what they are, and whether it knows the thing.
     Facts only; the user draws the conclusion. More about where it is goes into the slot. -->
<script setup lang="ts">
import { computed } from "vue";

import Icon from "@/components/ui/Icon.vue";
import { fmtAgo, fmtInt } from "@/lib/format";
import { byLang, t } from "@/lib/i18n";
import { className } from "@/lib/machinePage";
import type { ItemFacts } from "@/protocol/generated";

const props = defineProps<{ facts: ItemFacts; ofPlugin?: boolean }>();

/** Changed within this many days: somebody is using it. */
const RECENT = 30;
const recent = computed(() => props.facts.latest_mtime > 0 && Date.now() / 1000 - props.facts.latest_mtime < RECENT * 86400);
const mostly = computed(() => {
  const all = props.facts.classes.reduce((n, c) => n + c.bytes, 0);
  const some = props.facts.classes.filter((c) => all > 0 && c.bytes / all >= 0.05).slice(0, 3);
  return some.map((c) => t("{what} {pct}%", { what: className(c.class_id), pct: Math.round((c.bytes / all) * 100) })).join(byLang("、", ", "));
});
// what the rules know changes all the time (caches do): only the unknown is worth a second look
const look = computed(() => (props.facts.known ? props.facts.known.doubtful : props.facts.personal || recent.value));
/** Said only when it isn't of just now: what is written here can be of another time. */
const age = computed(() => (props.facts.as_of > 0 ? Date.now() / 1000 - props.facts.as_of : 0));
</script>

<template>
  <span class="item-facts">
    <span v-if="ofPlugin" :class="{ 'warn-text': look }">
      <Icon v-if="look" name="warning" :size="12" />
      {{ t("{n} 个文件", { n: fmtInt(facts.files) }) }}
      <template v-if="facts.latest_mtime"> · {{ t("最近改动 {ago}", { ago: fmtAgo(facts.latest_mtime) }) }}</template>
      <template v-if="mostly"> · {{ t("主要是{what}", { what: mostly }) }}</template>
    </span>
    <span v-if="ofPlugin && age > 600" :class="age > 86400 ? 'warn-text' : 'muted'">{{ t("这是 {ago}扫描时看到的，现在可能不一样", { ago: fmtAgo(facts.as_of) }) }}</span>
    <span v-if="facts.known?.keep" class="warn-text"><Icon name="warning" :size="12" /> {{ t("SpaceKnife 的规则说不要删。{title}：{reason}", { title: facts.known.title, reason: facts.known.reason }) }}</span>
    <span v-else-if="facts.known?.care" class="warn-text"><Icon name="warning" :size="12" /> {{ t("按名字和位置看，像是「{title}」：{reason}", { title: facts.known.title, reason: facts.known.reason }) }}</span>
    <span v-else-if="facts.known?.doubtful" class="warn-text">{{ t("名字像「{title}」，但里面主要是{what}。", { title: facts.known.title, what: mostly }) }}</span>
    <span v-else-if="facts.known" class="muted">
      {{
        facts.known.inside
          ? t("它在「{title}」（{folder}）里面：{reason}", { title: facts.known.title, folder: facts.known.inside, reason: facts.known.reason })
          : t("按名字和位置看，像是「{title}」：{reason}", { title: facts.known.title, reason: facts.known.reason })
      }}
    </span>
    <span v-else-if="ofPlugin" :class="look ? 'warn-text' : 'muted'">{{ t("SpaceKnife 不认得这是什么，说它能删的是插件。") }}</span>
    <slot />
  </span>
</template>
