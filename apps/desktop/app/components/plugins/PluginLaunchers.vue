<!-- The open plugins' icons in the title bar (docs/plugins.md, section 5.3), apart from the program's
     own buttons; more than four are in one menu. -->
<script setup lang="ts">
import { computed, onScopeDispose, ref } from "vue";

import PluginIcon from "@/components/plugins/PluginIcon.vue";
import Icon from "@/components/ui/Icon.vue";
import { useAway } from "@/composables/useAway";
import { t } from "@/lib/i18n";
import { launchPlugin, pluginInSight } from "@/state/plugins";
import { toast, useApp } from "@/state/store";

const offers = useApp((s) => s.pluginOffers);
const here = computed(() => offers.value.filter((p) => p.places.some((x) => x.place === "title")));
const seen = useApp((s) => (pluginInSight(s) ? s.plugin!.id : ""));
const fresh = useApp((s) => s.pluginNew);
/** the open one while it is at work, and what it says */
const at = useApp((s) => (s.plugin && (s.plugin.busy || (s.plugin.loading && s.plugin.phase !== "ended")) ? s.plugin.id : ""));
const says = useApp((s) => s.plugin?.busy?.text ?? "");
/** for how many minutes: put away, it goes on as fast as before, and the user may have forgotten it */
const since = useApp((s) => s.plugin?.busySince ?? 0);
const now = ref(Date.now());
const clock = window.setInterval(() => (now.value = Date.now()), 15_000);
onScopeDispose(() => clearInterval(clock));
const minutes = computed(() => (since.value ? Math.floor((now.value - since.value) / 60_000) : 0));
function title(p: { id: string; name: string }): string {
  if (at.value !== p.id) return t("插件「{name}」", { name: p.name });
  const what = says.value ? t("插件「{name}」说：{text}", { name: p.name, text: says.value }) : t("插件「{name}」：正在打开", { name: p.name });
  return minutes.value ? `${what}\n${t("已经忙了 {n} 分钟", { n: minutes.value })}` : what;
}
const menu = ref(false);

const go = (id: string): void => {
  menu.value = false;
  void launchPlugin(id).catch((err: unknown) => toast(err instanceof Error ? err.message : String(err)));
};
useAway(menu, ".plugin-launch");
</script>

<template>
  <template v-if="here.length">
    <template v-if="here.length <= 4">
      <button v-for="p in here" :key="p.id" :class="['title-btn', { fresh: fresh === p.id, working: at === p.id }]" :aria-label="title(p)" :title="title(p)" :aria-pressed="seen === p.id" @click="go(p.id)">
        <PluginIcon :icon="p.icon" mark />
      </button>
    </template>
    <div v-else class="menu-anchor plugin-launch">
      <button :class="['title-btn', { fresh: here.some((p) => p.id === fresh), working: here.some((p) => p.id === at) }]" :aria-label="t('插件')" :title="t('插件')" aria-haspopup="menu" :aria-expanded="menu" @click="menu = !menu"><Icon name="plugin" /></button>
      <div v-if="menu" class="menu" role="menu">
        <button v-for="p in here" :key="p.id" role="menuitem" :class="['menu-item', { working: at === p.id }]" :title="at === p.id ? title(p) : undefined" @click="go(p.id)">
          <PluginIcon :icon="p.icon" />
          <span class="plugin-name">{{ p.name }}</span>
        </button>
      </div>
    </div>
    <span class="title-sep" aria-hidden="true" />
  </template>
</template>
