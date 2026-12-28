<!-- A plugin wants to put things into the Delete basket (docs/plugins.md, section 5.4): the program
     asks, with what it found out itself about each; nothing the plugin or its model says is here. -->
<script setup lang="ts">
import { computed } from "vue";

import ItemFacts from "@/components/plugins/ItemFacts.vue";
import PluginQuestion from "@/components/plugins/PluginQuestion.vue";
import { fmtInt, fmtSize } from "@/lib/format";
import { t } from "@/lib/i18n";
import { answerPlugin } from "@/state/plugins";
import { useApp } from "@/state/store";

const plugin = useApp((s) => s.plugin);
const wanted = computed(() => {
  const q = plugin.value?.question;
  return q?.dialog && q.stage ? { request: q.request, ask: q.stage } : null;
});
const share = computed(() => {
  const a = wanted.value!.ask;
  return a.folder_alloc > 0 ? Math.round((a.alloc / a.folder_alloc) * 100) : 0;
});
</script>

<template>
  <PluginQuestion
    v-if="wanted && plugin"
    :request="wanted.request"
    :title="t('插件「{name}」要把 {n} 项放进删除篮（{size}）', { name: plugin.name, n: wanted.ask.items.length, size: fmtSize(wanted.ask.alloc) })"
    :yes="t('放进删除篮')"
    :no="t('不放')"
    @answer="(yes) => void answerPlugin(yes)"
  >
    <ul class="plugin-question-list">
      <li v-for="i in wanted.ask.items" :key="i.path">
        <span class="plugin-question-item">
          <span class="mono">{{ i.path }}</span>
          <span class="mono">{{ fmtSize(i.alloc) }}</span>
        </span>
        <ItemFacts :facts="i.facts" of-plugin />
      </li>
    </ul>
    <p v-if="wanted.ask.folder">{{ t("它们都在 {folder} 里，占这个文件夹的 {pct}%。", { folder: wanted.ask.folder, pct: share }) }}</p>
    <p v-if="wanted.ask.there">{{ t("删除篮里已经有它放的 {n} 项（{size}）。", { n: fmtInt(wanted.ask.there), size: fmtSize(wanted.ask.there_alloc) }) }}</p>
    <p class="muted">{{ t("放进去还不会删除，删不删之后由你在删除篮里决定。上面写的都是 SpaceKnife 自己查到的。") }}</p>
  </PluginQuestion>
</template>
