<!-- Above the picture of a scan that just finished: what the plugins offer to do with it, three at
     most (docs/plugins.md, section 5.3). It goes when the user closes it or goes on in the picture. -->
<script setup lang="ts">
import { computed } from "vue";

import PluginIcon from "@/components/plugins/PluginIcon.vue";
import Icon from "@/components/ui/Icon.vue";
import { t } from "@/lib/i18n";
import { offeredIn } from "@/lib/plugins";
import { chooseCommand } from "@/state/plugins";
import { set, type Tab, useApp } from "@/state/store";

const props = defineProps<{ tab: Tab }>();
const offers = useApp((s) => s.pluginOffers);
const done = useApp((s) => s.scanDone !== null && s.scanDone === props.tab.scanId);
const buttons = computed(() => (done.value ? offeredIn(offers.value, "scan-done").slice(0, 3) : []));
const close = () => set({ scanDone: null });
const go = (id: string, command: string) => (close(), chooseCommand(id, command));
</script>

<template>
  <div v-if="buttons.length" class="plugin-moved scan-done" role="status">
    <Icon name="check" :size="14" />
    <span>{{ t("{title} 扫完了", { title: tab.title }) }}</span>
    <button v-for="{ plugin: p, place } in buttons" :key="p.id" class="ghost small plugin-offer" @click="go(p.id, place.command)">
      <PluginIcon :icon="p.icon" :size="14" mark />
      <span class="plugin-name">{{ place.title }}</span>
      <span class="plugin-whose">{{ t("（插件「{name}」）", { name: p.name }) }}</span>
    </button>
    <span class="flex" />
    <button class="icon-btn small" :aria-label="t('知道了')" :title="t('知道了')" @click="close"><Icon name="close" :size="12" /></button>
  </div>
</template>
