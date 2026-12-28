<!-- A plugin's words on what it is at, marked as its own, with a bar drawn by the program. Without a
     total there is no percentage: nobody knows it. -->
<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from "vue";

import { fmtInt } from "@/lib/format";
import { t } from "@/lib/i18n";
import type { PluginBusy } from "@/protocol/generated";
import { closePlugin, stopWork } from "@/state/plugins";

const props = defineProps<{ busy: PluginBusy }>();
const share = computed(() => (props.busy.total ? Math.min(100, ((props.busy.done ?? 0) / props.busy.total) * 100) : null));
const count = computed(() => {
  const { done, total } = props.busy;
  if (done == null) return "";
  return total ? `${fmtInt(done)} / ${fmtInt(total)}` : t("已经 {n}", { n: fmtInt(done) });
});

/** They asked it to stop; a while later it still hasn't. */
const stopping = ref<"" | "asked" | "late">("");
let timer = 0;
function stop(): void {
  stopping.value = "asked";
  stopWork();
  timer = window.setTimeout(() => (stopping.value = "late"), 5000);
}
watch(
  () => props.busy.stop,
  (can) => can || ((stopping.value = ""), clearTimeout(timer)),
);
onScopeDispose(() => clearTimeout(timer));
</script>

<template>
  <div class="plugin-progress">
    <div class="plugin-progress-line">
      <span class="plugin-progress-text" role="status" :title="busy.text">{{ t("插件说：{text}", { text: busy.text }) }}</span>
      <span v-if="count" class="mono muted">{{ count }}</span>
      <button v-if="busy.stop && !stopping" class="ghost small" @click="stop">{{ t("停下") }}</button>
      <span v-else-if="stopping === 'asked'" class="muted">{{ t("正在停…") }}</span>
    </div>
    <div :class="['sb-bar', { indeterminate: share === null }]" role="progressbar" :aria-label="t('插件说：{text}', { text: busy.text })" :aria-valuemin="share === null ? undefined : 0" :aria-valuemax="share === null ? undefined : 100" :aria-valuenow="share === null ? undefined : Math.round(share)">
      <span :style="share === null ? undefined : { width: `${share}%` }" />
    </div>
    <div v-if="busy.detail" class="plugin-progress-detail mono muted" :title="busy.detail">{{ busy.detail }}</div>
    <div v-if="stopping === 'late'" class="plugin-progress-line" role="alert">
      <span>{{ t("它还没有停下") }}</span>
      <button class="ghost small" @click="closePlugin()">{{ t("关闭插件") }}</button>
    </div>
  </div>
</template>
