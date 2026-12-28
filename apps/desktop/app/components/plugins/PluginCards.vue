<!-- What the plugins offer on the start page (docs/plugins.md, section 5.3): a card each, drawn by the
     program with what is in their manifests. -->
<script setup lang="ts">
import { computed } from "vue";

import PluginIcon from "@/components/plugins/PluginIcon.vue";
import { t } from "@/lib/i18n";
import { offeredIn, sourceBadge } from "@/lib/plugins";
import { chooseCommand } from "@/state/plugins";
import { useApp } from "@/state/store";

const offers = useApp((s) => s.pluginOffers);
const cards = computed(() => offeredIn(offers.value, "start"));
</script>

<template>
  <section v-if="cards.length" class="plugin-cards" :aria-label="t('插件')">
    <div v-for="{ plugin: p, place } in cards" :key="p.id" class="plugin-card">
      <div class="plugin-title">
        <PluginIcon :icon="p.icon" :size="20" mark />
        <span class="plugin-name">{{ p.name }}</span>
        <span :class="['set-badge', { warn: p.source !== 'official' }]">{{ t("插件 · {source}", { source: sourceBadge(p.source) }) }}</span>
      </div>
      <p v-if="p.description" class="muted small">{{ p.description }}</p>
      <button class="ghost small" @click="chooseCommand(p.id, place.command)">{{ place.title }}</button>
    </div>
  </section>
</template>
