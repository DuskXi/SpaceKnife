<!-- What the user is told of a plugin (docs/plugins.md, section 8.6): facts and advice, from
     SpaceKnife's advisories or found out on this computer. Nothing is done to the plugin; the
     buttons in the slot are the user's.
     The texts come from outside: they scroll in a place of their own, so that no length of them
     pushes anything away, and in the panel (`brief`) there is a line until the user asks for more. -->
<script setup lang="ts">
import { ref } from "vue";

import { t } from "@/lib/i18n";
import type { PluginAdvisory } from "@/protocol/generated";

const props = defineProps<{ advisories: PluginAdvisory[]; brief?: boolean }>();
const whole = ref(!props.brief);

const from = (a: PluginAdvisory): string => {
  if (!a.entry) return t("在这台电脑上核对出来的");
  return a.date ? t("SpaceKnife 写于 {date}，第 {n} 条", { date: a.date, n: a.entry }) : t("SpaceKnife 写的，第 {n} 条", { n: a.entry });
};
</script>

<template>
  <div class="plugin-advisories" role="note" :aria-label="t('风险提示')">
    <div v-if="!whole" class="plugin-advisory-line"><strong>{{ t("风险提示") }}</strong> {{ advisories[0]?.reason }}</div>
    <template v-else>
      <div class="plugin-advisory-texts" tabindex="0">
        <div v-for="a in advisories" :key="a.mark">
          <div class="plugin-advisory-head"><strong>{{ t("风险提示") }}</strong> <span class="muted small">{{ from(a) }}</span></div>
          <p>{{ a.reason }}</p>
          <p>{{ t("建议：{advice}", { advice: a.advice }) }}</p>
          <p v-if="a.more" class="muted small">{{ t("还有 {n} 条没有列出", { n: a.more }) }}</p>
        </div>
      </div>
      <p class="muted small">{{ t("以上是信息和建议，用不用由你决定。") }}</p>
    </template>
    <div class="plugin-buttons">
      <button v-if="brief" class="ghost small" :aria-expanded="whole" @click="whole = !whole">{{ whole ? t("收起") : t("看全文") }}</button>
      <slot />
    </div>
  </div>
</template>
