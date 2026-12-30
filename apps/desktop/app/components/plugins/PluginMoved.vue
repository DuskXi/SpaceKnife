<!-- Above the picture that a plugin changed (docs/plugins.md, section 5.2): that it did, in the
     program's words, what it says of it, and the way back. What it says of blocks it marked stands
     beside them (visual/MarkNote.vue) and isn't said twice. -->
<script setup lang="ts">
import { computed } from "vue";

import Icon from "@/components/ui/Icon.vue";
import { t } from "@/lib/i18n";
import { dismissMoved, putBack } from "@/state/pluginShow";
import { type Tab, useApp } from "@/state/store";

const props = defineProps<{ tab: Tab }>();
const moved = useApp((s) => s.moved);
const here = computed(() => (moved.value?.shown && (moved.value.tabs.includes(props.tab.id) || !moved.value.tabs.length) ? moved.value : null));
const beside = useApp((s) => [...props.tab.viewIds, props.tab.compare?.viewId].some((id) => id && s.views[id]?.marks?.note && s.views[id]!.noted !== false));
const words = computed(() => {
  const m = here.value;
  if (!m) return "";
  const { name } = m.by;
  if (!m.tabs.length) return t("插件「{name}」说：{note}", { name, note: m.note });
  return m.note && !beside.value ? t("插件「{name}」切换了视图。它说：{note}", { name, note: m.note }) : t("插件「{name}」切换了视图", { name });
});
</script>

<template>
  <div v-if="here" class="plugin-moved" role="status">
    <Icon name="plugin" :size="14" />
    <span class="flex">{{ words }}</span>
    <button v-if="here.tabs.length" class="ghost small" @click="putBack()">{{ t("换回来") }}</button>
    <button class="icon-btn small" :aria-label="t('知道了')" :title="t('知道了')" @click="dismissMoved()"><Icon name="close" :size="12" /></button>
  </div>
</template>
