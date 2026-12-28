<!-- What is written on the marks (visual/marks.ts): the numbers of several, rings around those too
     small to be found, and what is in a block that has no block of its own. Elements, not another
     canvas of the picture's size. Text as text; nothing here takes a click. -->
<script setup lang="ts">
import { ref } from "vue";

import { said } from "@/visual/inside";
import type { MarkSet } from "@/visual/marks";

defineProps<{ set: MarkSet }>();

const layer = ref<HTMLElement | null>(null);
/** The host fades it with the marks. */
const fade = (level: number): void => void (layer.value && (layer.value.style.opacity = String(level)));
defineExpose({ fade });
</script>

<template>
  <div ref="layer" class="mark-tags" aria-hidden="true">
    <svg v-if="set.marks.some((m) => m.badge?.stem)">
      <template v-for="under in [true, false]" :key="String(under)">
        <template v-for="m in set.marks" :key="m.no">
          <line v-if="m.badge?.stem" :class="{ under }" :x1="m.badge.stem[0].x / set.dpr" :y1="m.badge.stem[0].y / set.dpr" :x2="m.badge.stem[1].x / set.dpr" :y2="m.badge.stem[1].y / set.dpr" />
        </template>
      </template>
    </svg>
    <template v-for="m in set.marks" :key="m.no">
      <i v-if="m.ring" class="mark-ring" :style="{ left: `${(m.ring.x - m.ring.r) / set.dpr}px`, top: `${(m.ring.y - m.ring.r) / set.dpr}px`, width: `${(2 * m.ring.r) / set.dpr}px`, height: `${(2 * m.ring.r) / set.dpr}px` }" />
      <b v-if="m.badge" class="mark-no" :style="{ left: `${(m.badge.x - m.badge.w / 2) / set.dpr}px`, top: `${(m.badge.y - m.badge.h / 2) / set.dpr}px`, width: `${m.badge.w / set.dpr}px` }">{{ m.no }}</b>
    </template>
    <span v-for="(c, i) in set.chips" :key="i" class="mark-chip" :style="{ left: `${c.x / set.dpr}px`, top: `${c.y / set.dpr}px`, width: `${c.w / set.dpr}px` }">{{ said(c.text) }}</span>
  </div>
</template>
