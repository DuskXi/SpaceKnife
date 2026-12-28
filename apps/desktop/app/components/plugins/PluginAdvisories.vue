<!-- What the user is told of a plugin (docs/plugins.md, section 8.6): facts and advice, from
     SpaceKnife's advisories or found out on this computer. Nothing is done to the plugin; the
     buttons in the slot are the user's. -->
<script setup lang="ts">
import { t } from "@/lib/i18n";
import type { PluginAdvisory } from "@/protocol/generated";

defineProps<{ advisories: PluginAdvisory[] }>();

const from = (a: PluginAdvisory): string => {
  if (!a.entry) return t("在这台电脑上核对出来的");
  return a.date ? t("SpaceKnife 写于 {date}，第 {n} 条", { date: a.date, n: a.entry }) : t("SpaceKnife 写的，第 {n} 条", { n: a.entry });
};
</script>

<template>
  <div class="plugin-advisories" role="note" :aria-label="t('风险提示')">
    <div v-for="a in advisories" :key="a.entry">
      <div class="plugin-advisory-head"><strong>{{ t("风险提示") }}</strong> <span class="muted small">{{ from(a) }}</span></div>
      <p>{{ a.reason }}</p>
      <p>{{ t("建议：{advice}", { advice: a.advice }) }}</p>
    </div>
    <p class="muted small">{{ t("以上是信息和建议，用不用由你决定。") }}</p>
    <div class="plugin-buttons"><slot /></div>
  </div>
</template>
