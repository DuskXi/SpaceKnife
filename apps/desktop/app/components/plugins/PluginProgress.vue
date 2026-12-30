<!-- A plugin's words on what it is at, marked as its own, with a bar drawn by the program. Without a
     total there is no percentage: nobody knows it. `line`: all in one line, for the foot of the panel. -->
<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from "vue";

import { fmtInt } from "@/lib/format";
import { t } from "@/lib/i18n";
import type { PluginBusy } from "@/protocol/generated";
import { closePlugin, stopWork } from "@/state/plugins";

const props = defineProps<{ busy: PluginBusy; line?: boolean }>();
const emit = defineEmits<{ stop: [] }>();
const says = computed(() => t("插件说：{text}", { text: props.line && props.busy.detail ? `${props.busy.text} · ${props.busy.detail}` : props.busy.text }));
const share = computed(() => (props.busy.total ? Math.min(100, ((props.busy.done ?? 0) / props.busy.total) * 100) : null));
const count = computed(() => {
  const { done, total } = props.busy;
  if (done == null) return "";
  return total ? `${fmtInt(done)} / ${fmtInt(total)}` : t("已经 {n}", { n: fmtInt(done) });
});

/** Read out: not each of ten a second, only the last, with time to hear it. */
const SAID_EVERY_MS = 3000;
const spoken = ref("");
let spokenAt = 0;
let speaks = 0;
watch(
  () => props.busy.text,
  () => {
    clearTimeout(speaks);
    speaks = window.setTimeout(() => ((spokenAt = Date.now()), (spoken.value = t("插件说：{text}", { text: props.busy.text }))), Math.max(0, spokenAt + SAID_EVERY_MS - Date.now()));
  },
  { immediate: true },
);

/** They asked it to stop; a while later it still hasn't, whatever it says of itself meanwhile. */
const stopping = ref<"" | "asked" | "late">("");
let timer = 0;
function stop(): void {
  stopping.value = "asked";
  emit("stop");
  stopWork();
  timer = window.setTimeout(() => (stopping.value = "late"), 5000);
}
onScopeDispose(() => (clearTimeout(timer), clearTimeout(speaks)));
</script>

<template>
  <div :class="['plugin-progress', { line }]">
    <span class="sr-only" role="status">{{ spoken }}</span>
    <div v-if="!line || stopping !== 'late'" class="plugin-progress-line">
      <span class="plugin-progress-text" :title="says">{{ says }}</span>
      <span v-if="count" class="mono muted">{{ count }}</span>
      <span v-if="stopping === 'asked'" class="muted">{{ t("正在停…") }}</span>
      <button v-else-if="busy.stop && !stopping" class="ghost small" @click="stop">{{ t("停下") }}</button>
    </div>
    <div :class="['sb-bar', { indeterminate: share === null }]" role="progressbar" :aria-label="says" :aria-valuemin="share === null ? undefined : 0" :aria-valuemax="share === null ? undefined : 100" :aria-valuenow="share === null ? undefined : Math.round(share)">
      <span :style="share === null ? undefined : { width: `${share}%` }" />
    </div>
    <div v-if="busy.detail && !line" class="plugin-progress-detail muted" :title="busy.detail">{{ t("插件说：{text}", { text: busy.detail }) }}</div>
    <div v-if="stopping === 'late'" class="plugin-progress-line" role="alert">
      <span class="plugin-progress-text">{{ t("它还没有停下") }}</span>
      <button class="ghost small" @click="closePlugin()">{{ t("关闭插件") }}</button>
    </div>
  </div>
</template>
