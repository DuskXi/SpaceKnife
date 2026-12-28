<!-- What a plugin says it is at, in a bar above its page (docs/plugins.md, section 5.7). What is over
     in a moment is not shown, and what is shown stays for a moment: the page below moves with it. -->
<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, watch } from "vue";

import PluginProgress from "@/components/plugins/PluginProgress.vue";
import type { PluginBusy } from "@/protocol/generated";
import { useApp } from "@/state/store";

const AFTER_MS = 400;
const STAYS_MS = 600;

const busy = useApp((s) => (s.plugin?.busy?.bar ? s.plugin.busy : null));
const there = computed(() => !!busy.value);
const shown = ref(false);
/** the last of it, for the moment it stays */
const last = shallowRef<PluginBusy | null>(null);
let since = 0;
let timer = 0;
watch(busy, (b) => b && (last.value = b), { immediate: true });
watch(
  there,
  (on) => {
    clearTimeout(timer);
    if (on === shown.value) return;
    const wait = on ? AFTER_MS : Math.max(0, since + STAYS_MS - Date.now());
    timer = window.setTimeout(() => ((shown.value = on), (since = Date.now())), wait);
  },
  { immediate: true },
);
onScopeDispose(() => clearTimeout(timer));
</script>

<template>
  <div v-if="shown && last" class="plugin-busy"><PluginProgress :busy="last" /></div>
</template>
