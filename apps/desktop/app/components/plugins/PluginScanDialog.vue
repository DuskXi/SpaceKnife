<!-- A plugin wants to scan something large (docs/plugins.md, section 5.1): the program asks, in its
     own words; nothing in here is the plugin's but its name. -->
<script setup lang="ts">
import { computed, ref, watch } from "vue";

import Icon from "@/components/ui/Icon.vue";
import { fmtAgo, fmtDuration, fmtInt, fmtSize } from "@/lib/format";
import { t } from "@/lib/i18n";
import type { PluginScanPlace } from "@/protocol/generated";
import { answerScan } from "@/state/plugins";
import { useApp } from "@/state/store";

/** Before this the user may still be typing to the plugin, or clicking something in it. */
const NOT_YET = 500;

const plugin = useApp((s) => s.plugin);
const wanted = computed(() => (plugin.value?.scan?.dialog ? plugin.value.scan : null));
const places = computed(() => wanted.value?.ask.places ?? []);
const remember = ref(false);
const ready = ref(false);
const box = ref<HTMLElement | null>(null);
watch(
  () => wanted.value?.request,
  (now, _old, onCleanup) => {
    remember.value = ready.value = false;
    if (now === undefined) return;
    window.sk.plugins?.focus(false); // Esc is for the dialog; no button has the focus yet
    box.value?.focus();
    const timer = setTimeout(() => (ready.value = true), NOT_YET);
    onCleanup(() => clearTimeout(timer));
  },
  { flush: "post" },
);

function about(p: PluginScanPlace): string {
  const size = p.total ? t("已用 {used}，共 {total}", { used: fmtSize(p.used ?? 0), total: fmtSize(p.total, true) }) : "";
  const what = { volume: t("整块盘"), removable: t("可移动的盘"), network: t("在网络上的另一台电脑里"), home: t("你的用户文件夹，或者包着它的文件夹"), folder: "" }[p.kind];
  return [what && p.label ? t("{what}「{label}」", { what, label: p.label }) : what, size].filter(Boolean).join(t("，"));
}
const last = (p: PluginScanPlace) =>
  p.last
    ? t("上次扫描是{ago}：{items} 项，占 {size}，用了 {time}", { ago: fmtAgo(p.last.at), items: fmtInt(p.last.items), size: fmtSize(p.last.bytes), time: fmtDuration(p.last.seconds) })
    : p.total ? t("没有以前扫描的记录") : t("没有以前扫描的记录，不知道有多大");
const answer = (allow: boolean) => void answerScan(allow, allow && remember.value);
</script>

<template>
  <div v-if="wanted && plugin" class="modal-back" role="presentation">
    <div ref="box" class="modal plugin-scan" role="dialog" aria-modal="true" aria-labelledby="plugin-scan-title" tabindex="-1" @keydown.esc.stop="answer(false)">
      <h3 id="plugin-scan-title">
        <Icon name="plugin" :size="16" />
        {{ places.length === 1 ? t("插件「{name}」要扫描 {path}", { name: plugin.name, path: places[0]!.path }) : t("插件「{name}」要扫描 {n} 个地方", { name: plugin.name, n: places.length }) }}
      </h3>
      <ul class="plugin-scan-places">
        <li v-for="p in places" :key="p.path">
          <span v-if="places.length > 1" class="mono">{{ p.path }}</span>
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
      <div class="modal-buttons">
        <button class="ghost" @click="answer(false)">{{ t("不扫") }}</button>
        <button class="primary" :disabled="!ready" @click="answer(true)">{{ t("扫描") }}</button>
      </div>
    </div>
  </div>
</template>
