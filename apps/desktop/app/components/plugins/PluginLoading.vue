<!-- In the place of a plugin's page until there is something to see in it (docs/plugins.md, section
     5.7): from the click on, whatever the plugin does or doesn't say. The page loads meanwhile, out
     of sight. -->
<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from "vue";

import PluginIcon from "@/components/plugins/PluginIcon.vue";
import PluginProgress from "@/components/plugins/PluginProgress.vue";
import { t } from "@/lib/i18n";
import { reopenPlugin, showAnyway } from "@/state/plugins";
import { useApp } from "@/state/store";

/** The user can do something about it. */
const LONG_MS = 5000;
/** A page that says itself when it is ready has said nothing at all. */
const QUIET_MS = 15_000;

const plugin = useApp((s) => s.plugin);
const step = computed(() => {
  const p = plugin.value;
  if (!p?.view) return t("正在准备网页组件…");
  return p.phase === "opening" ? t("正在载入页面…") : p.waits ? t("页面载入了，等插件说准备好") : t("正在画出页面…");
});

const long = ref(false);
const quiet = ref(false);
let timers: number[] = [];
const wait = (): void => {
  timers.forEach(clearTimeout);
  quiet.value = false;
  timers = [window.setTimeout(() => (quiet.value = true), QUIET_MS)];
};
const late = window.setTimeout(() => (long.value = true), LONG_MS);
watch([() => plugin.value?.busy, step], wait, { immediate: true });
onScopeDispose(() => [...timers, late].forEach(clearTimeout));
</script>

<template>
  <div v-if="plugin" class="plugin-loading">
    <span class="plugin-loading-icon"><PluginIcon :icon="plugin.icon" :size="40" /></span>
    <strong class="plugin-name">{{ plugin.name }}</strong>
    <span class="muted small" role="status">{{ step }}</span>
    <PluginProgress v-if="plugin.busy" :busy="plugin.busy" />
    <div v-else class="sb-bar indeterminate" role="progressbar" :aria-label="step"><span /></div>
    <p v-if="(quiet || (long && plugin.trouble)) && plugin.view" class="small" role="alert">{{ plugin.trouble ? t("它一直没有说好了。{why}", { why: plugin.trouble }) : t("它一直没有说好了") }}</p>
    <div v-if="long" class="plugin-buttons">
      <button v-if="plugin.view" class="ghost small" @click="showAnyway()">{{ t("直接显示") }}</button>
      <button class="ghost small" @click="reopenPlugin()">{{ t("重新打开") }}</button>
    </div>
  </div>
</template>
