<!-- One of the largest files in the details panel (TopRow in shell/Inspector.tsx); a click locates it.
     Its colour is the one it has in the picture (`kind`, composables/useFileKinds.ts); of `cls`, its
     class, until that is known. -->
<script setup lang="ts">
import { computed } from "vue";

import { fmtPct, fmtSize } from "@/lib/format";
import { NONE } from "@/lib/classTree";
import { t } from "@/lib/i18n";
import type { NodeInfo } from "@/protocol/generated";
import { colorsOf } from "@/state/classLevel";
import { reveal } from "@/state/reveal";
import { useApp } from "@/state/store";

const props = defineProps<{ node: NodeInfo; rel: string; tag: string | null; cls: string; kind: number; whole: number; viewId: string }>();
const colors = useApp((s) => (void s.theme, colorsOf(props.viewId, s)));
const color = computed(() => (props.kind === NONE ? colors.value.top(props.cls) : colors.value.hex(props.kind)));
</script>

<template>
  <button class="top-row" @click="reveal(viewId, node.id)">
    <span class="top-line">
      <span class="swatch" :style="{ background: color }" />
      <span class="top-name">{{ node.name }}</span>
      <span v-if="tag" :class="['tag-mini', tag]" role="img" :aria-label="t('{tag} 标签', { tag })" />
      <span class="flex" />
      <span class="mono">{{ fmtSize(node.alloc) }}</span>
    </span>
    <span class="top-sub mono">
      <span><bdi dir="ltr">{{ rel }}</bdi></span>
      <span>{{ fmtPct(node.alloc, whole) }}</span>
    </span>
    <span class="top-bar">
      <span :style="{ width: `${whole ? (node.alloc / whole) * 100 : 0}%`, background: color }" />
    </span>
  </button>
</template>
