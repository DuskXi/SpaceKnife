<!-- Another plugin is wanted while the open one is at work: only one runs at a time (docs/plugins.md,
     section 5.3). -->
<script setup lang="ts">
import { nextTick, ref, watch } from "vue";

import { t } from "@/lib/i18n";
import { switchPlugin } from "@/state/plugins";
import { useApp } from "@/state/store";

const wanted = useApp((s) => s.pluginSwitch);
const stay = ref<HTMLButtonElement | null>(null);
watch(wanted, async (w) => {
  await nextTick();
  if (w) stay.value?.focus(); // Enter alone stops nothing
});
</script>

<template>
  <div v-if="wanted" class="modal-back" role="presentation" @mousedown="switchPlugin(false)">
    <div class="modal" role="alertdialog" aria-modal="true" aria-labelledby="plugin-switch" @mousedown.stop @keydown.esc="switchPlugin(false)">
      <h3 id="plugin-switch">{{ t("插件「{name}」还在忙", { name: wanted.from }) }}</h3>
      <p>{{ t("同时只开一个插件。打开「{name}」会停下它正在做的事。", { name: wanted.to.name }) }}</p>
      <div class="modal-buttons">
        <button ref="stay" class="ghost" @click="switchPlugin(false)">{{ t("先不打开") }}</button>
        <button class="primary" @click="switchPlugin(true)">{{ t("停下它，打开「{name}」", { name: wanted.to.name }) }}</button>
      </div>
    </div>
  </div>
</template>
