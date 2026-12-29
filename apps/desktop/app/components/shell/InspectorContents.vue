<!-- 「里面是什么」 in the details (UI-MAIN-71, docs/composition.md): what the folder looks like by the
     names, extensions and sizes in it, and its parts. Where a rule knows the folder the rule has said
     what it is (KnownPlace): here are only the parts then. -->
<script setup lang="ts">
import { computed, ref } from "vue";

import Icon from "@/components/ui/Icon.vue";
import { fmtSize } from "@/lib/format";
import { t } from "@/lib/i18n";
import { insideOf, lookColor, lookTitle, partsShown } from "@/lib/look";
import { palette } from "@/lib/theme";
import type { ClassLevels, FolderLook } from "@/protocol/generated";
import { colorsOf } from "@/state/classLevel";
import { useApp } from "@/state/store";

const props = defineProps<{ look: FolderLook; known: boolean; viewId: string; levels: ClassLevels | null }>();
const colors = useApp((s) => (void s.theme, colorsOf(props.viewId, s)));
const why = ref(false);

const shown = computed(() => {
  const inside = insideOf(colors.value.tree, props.levels);
  const { parts, rest } = partsShown(props.look, 5);
  const list = parts.map((p) => ({ key: p.material, name: p.name, bytes: p.bytes, share: p.share, color: lookColor(p.material, p.bytes, colors.value, inside) }));
  if (rest) list.push({ key: "rest", name: t("其余的"), bytes: rest.bytes, share: rest.share, color: palette().treemap.class.other });
  return list;
});
const pct = (x: number) => `${Math.max(1, Math.round(x * 100))}%`;
</script>

<template>
  <section class="ins-section contents">
    <h3>{{ t("里面是什么") }}</h3>
    <div v-if="!known" class="contents-head">
      <b>{{ lookTitle(look) }}</b>
      <span v-if="look.sure" class="contents-sure">{{ look.sure === "high" ? t("把握高") : t("把握中等") }}</span>
    </div>
    <template v-if="shown.length">
      <div class="cstat-stack" aria-hidden="true"><span v-for="p in shown" :key="p.key" :style="{ flexGrow: p.share, background: p.color }" /></div>
      <ul class="contents-parts">
        <li v-for="p in shown" :key="p.key" :data-material="p.key">
          <span class="swatch" :style="{ background: p.color }" />
          <span>{{ p.name }}</span>
          <span class="mono">{{ fmtSize(p.bytes) }}</span>
          <span class="mono strong">{{ pct(p.share) }}</span>
        </li>
      </ul>
    </template>
    <template v-if="!known && look.why.length">
      <button class="contents-why" :aria-expanded="why" @click="why = !why"><Icon :name="why ? 'chevronDown' : 'chevronRight'" :size="12" />{{ t("凭什么") }}</button>
      <ul v-if="why" class="contents-reasons">
        <li v-for="(w, i) in look.why" :key="i">{{ w.text }}</li>
      </ul>
    </template>
    <p class="contents-note">{{ t("按名字、扩展名和大小推断，没有读文件内容。只说是什么，不代表能不能删。") }}</p>
  </section>
</template>
