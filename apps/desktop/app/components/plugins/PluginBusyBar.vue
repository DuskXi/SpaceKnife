<!-- What a plugin says it is at, at the foot of its panel (docs/plugins.md, section 5.7). The place is
     kept from the first time on, also when the plugin is at nothing: its page doesn't move when the bar
     comes and goes, which is just when the user begins to click in it. What is over in a moment is not
     shown, and what is shown stays for a moment. -->
<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, watch } from "vue";

import PluginProgress from "@/components/plugins/PluginProgress.vue";
import { t } from "@/lib/i18n";
import type { PluginBusy } from "@/protocol/generated";
import { keepFoot } from "@/state/plugins";
import { useApp } from "@/state/store";

const AFTER_MS = 400;
const STAYS_MS = 600;
/** At nothing for so long, it is something else that it is at next. */
const ANOTHER_MS = 2000;

const foot = useApp((s) => !!s.plugin?.foot);
const busy = useApp((s) => (s.plugin?.busy?.bar ? s.plugin.busy : null));
const there = computed(() => !!busy.value);
const shown = ref(false);
/** the last of it, for the moment it stays */
const last = shallowRef<PluginBusy | null>(null);
const work = ref(0);
let since = 0;
let ended = 0;
let timer = 0;
watch(busy, (b) => b && (last.value = b), { immediate: true });
watch(
  there,
  (on) => {
    clearTimeout(timer);
    if (on && ended && Date.now() - ended > ANOTHER_MS) work.value++;
    if (!on) ended = Date.now();
    if (on === shown.value) return;
    const wait = on ? AFTER_MS : Math.max(0, since + STAYS_MS - Date.now());
    timer = window.setTimeout(() => {
      [shown.value, since] = [on, Date.now()];
      if (on) keepFoot();
    }, wait);
  },
  { immediate: true },
);
onScopeDispose(() => clearTimeout(timer));
</script>

<template>
  <div v-if="foot || shown" class="plugin-busy">
    <!-- (hidden, not gone: whether it was asked to stop is remembered for as long as it is at the same) -->
    <PluginProgress v-if="last" v-show="shown" :key="work" :busy="last" line />
    <span v-if="!shown" class="muted">{{ t("它现在没有在忙") }}</span>
  </div>
</template>
