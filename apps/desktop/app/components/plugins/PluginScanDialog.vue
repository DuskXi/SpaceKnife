<!-- A plugin wants to scan something large (docs/plugins.md, section 5.1): the program asks, in its
     own words; nothing in here is the plugin's but its name. -->
<script setup lang="ts">
import { computed, ref, watch } from "vue";

import PluginQuestion from "@/components/plugins/PluginQuestion.vue";
import { fmtAgo, fmtDuration, fmtInt, fmtSize } from "@/lib/format";
import { t } from "@/lib/i18n";
import { driveMark } from "@/lib/places";
import type { PluginScanPlace } from "@/protocol/generated";
import { answerPlugin } from "@/state/plugins";
import { useApp } from "@/state/store";

const plugin = useApp((s) => s.plugin);
const wanted = computed(() => {
  const q = plugin.value?.question;
  return q?.dialog && q.scan ? { request: q.request, ask: q.scan } : null;
});
const places = computed(() => wanted.value?.ask.places ?? []);
const remember = ref(false);
watch(
  () => wanted.value?.request,
  () => (remember.value = false),
);

/** A drive that isn't this computer's: which kind, and what that means. */
function away(p: PluginScanPlace): string {
  const mark = driveMark(p);
  return mark ? [mark.text, mark.title?.split("\n")[0]].filter(Boolean).join(t("，")) : t("在网络上的另一台电脑里");
}
function about(p: PluginScanPlace): string {
  const size = p.total ? t("已用 {used}，共 {total}", { used: fmtSize(p.used ?? 0), total: fmtSize(p.total, true) }) : "";
  const what = { volume: t("整块盘"), removable: t("可移动的盘"), network: away(p), home: t("你的用户文件夹，或者包着它的文件夹"), folder: "" }[p.kind];
  return [what && p.label ? t("{what}「{label}」", { what, label: p.label }) : what, size].filter(Boolean).join(t("，"));
}
const last = (p: PluginScanPlace) =>
  p.last
    ? t("上次扫描是{ago}：{items} 项，占 {size}，用了 {time}", { ago: fmtAgo(p.last.at), items: fmtInt(p.last.items), size: fmtSize(p.last.bytes), time: fmtDuration(p.last.seconds) })
    : p.total ? t("没有以前扫描的记录") : t("没有以前扫描的记录，不知道有多大");
const answer = (allow: boolean) => void answerPlugin(allow, allow && remember.value);
</script>

<template>
  <PluginQuestion
    v-if="wanted && plugin"
    :request="wanted.request"
    :title="places.length === 1 ? t('插件「{name}」要扫描 {path}', { name: plugin.name, path: places[0]!.path }) : t('插件「{name}」要扫描 {n} 个地方', { name: plugin.name, n: places.length })"
    :yes="t('扫描')"
    :no="t('不扫')"
    @answer="answer"
  >
    <ul class="plugin-question-list">
      <li v-for="p in places" :key="p.path">
        <span v-if="places.length > 1" class="mono">{{ p.path }}</span>
        <span v-if="p.given" class="muted">{{ t("它写的是 {path}，指到这里。", { path: p.given }) }}</span>
        <span v-if="about(p)">{{ about(p) }}</span>
        <span class="muted">{{ last(p) }}</span>
      </li>
    </ul>
    <p v-if="wanted.ask.items != null">{{ t("已经读了 {n} 项，还没有读完，现在停着等你回答。", { n: fmtInt(wanted.ask.items) }) }}</p>
    <p v-if="wanted.ask.together > (wanted.ask.items ?? 0)">{{ t("它没有问过你的扫描，加起来读了 {n} 项。", { n: fmtInt(wanted.ask.together) }) }}</p>
    <p class="muted">{{ t("扫描在一个新标签里进行，随时可以暂停、停止。") }}</p>
    <p class="muted">{{ t("不是你要它扫的，就选「不扫」：文件名里的文字也可能让它这么做。") }}</p>
    <label class="export-check">
      <input v-model="remember" type="checkbox" />
      {{ places.length === 1 ? t("这次打开程序期间，它扫这里不再问") : t("这次打开程序期间，它扫这些地方不再问") }}
    </label>
  </PluginQuestion>
</template>
