<!-- 「只看这一类」 is on in a view: said in a corner of its picture, with the way back. -->
<script setup lang="ts">
import { computed } from "vue";

import Icon from "@/components/ui/Icon.vue";
import { t } from "@/lib/i18n";
import { lookOnlyAt } from "@/state/classLevel";
import { useApp } from "@/state/store";

const props = defineProps<{ viewId: string }>();
const only = useApp((s) => {
  const v = s.views[props.viewId];
  return s.classTree && v?.state.color_mode === "class" && !v.state.compare ? (v.onlyClass ?? null) : null;
});
const vocab = useApp((s) => s.vocab);
const name = computed(() => vocab.value?.classes.find((c) => c.id === only.value)?.name ?? "");
</script>

<template>
  <button v-if="only && name" class="class-only" :title="t('看回所有类别（Esc）')" @click="lookOnlyAt(viewId, null)">
    {{ t("只看「{name}」", { name }) }}
    <Icon name="close" :size="12" />
  </button>
</template>
