<!-- The open plugins' icons in the title bar (docs/plugins.md, section 5.3), apart from the program's
     own buttons; more than four are in one menu. -->
<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from "vue";

import PluginIcon from "@/components/plugins/PluginIcon.vue";
import Icon from "@/components/ui/Icon.vue";
import { t } from "@/lib/i18n";
import { launchPlugin, pluginInSight } from "@/state/plugins";
import { toast, useApp } from "@/state/store";

const offers = useApp((s) => s.pluginOffers);
const here = computed(() => offers.value.filter((p) => p.places.some((x) => x.place === "title")));
const seen = useApp((s) => (pluginInSight(s) ? s.plugin!.id : ""));
const fresh = useApp((s) => s.pluginNew);
const menu = ref(false);

const go = (id: string): void => {
  menu.value = false;
  void launchPlugin(id).catch((err: unknown) => toast(err instanceof Error ? err.message : String(err)));
};
const away = (e: Event): void => {
  if (e instanceof KeyboardEvent ? e.key === "Escape" : !(e.target instanceof Element && e.target.closest(".plugin-launch"))) menu.value = false;
};
watch(menu, (open) => {
  for (const e of ["pointerdown", "keydown"]) {
    if (open) window.addEventListener(e, away, true);
    else window.removeEventListener(e, away, true);
  }
});
onScopeDispose(() => ["pointerdown", "keydown"].forEach((e) => window.removeEventListener(e, away, true)));
</script>

<template>
  <template v-if="here.length">
    <template v-if="here.length <= 4">
      <button v-for="p in here" :key="p.id" :class="['title-btn', { fresh: fresh === p.id }]" :aria-label="t('插件「{name}」', { name: p.name })" :title="t('插件「{name}」', { name: p.name })" :aria-pressed="seen === p.id" @click="go(p.id)">
        <PluginIcon :icon="p.icon" mark />
      </button>
    </template>
    <div v-else class="menu-anchor plugin-launch">
      <button :class="['title-btn', { fresh: here.some((p) => p.id === fresh) }]" :aria-label="t('插件')" :title="t('插件')" aria-haspopup="menu" :aria-expanded="menu" @click="menu = !menu"><Icon name="plugin" /></button>
      <div v-if="menu" class="menu" role="menu">
        <button v-for="p in here" :key="p.id" role="menuitem" class="menu-item" @click="go(p.id)">
          <PluginIcon :icon="p.icon" />
          <span class="plugin-name">{{ p.name }}</span>
        </button>
      </div>
    </div>
    <span class="title-sep" aria-hidden="true" />
  </template>
</template>
