<!-- Where a plugin is looking (docs/plugins.md, section 5.8): a line around the block with a little
     light, and who it is. The user goes on looking at the picture meanwhile, so nothing is dimmed or
     covered; only how strong the line is changes. -->
<script setup lang="ts">
import { ref, watch } from "vue";

import { accentHex } from "@/lib/theme";

export interface LookBox {
  key: number;
  /** in the picture, CSS px */
  x: number;
  y: number;
  w: number;
  h: number;
  /** px of the picture for a CSS px */
  dpr: number;
  /** its outline in the picture's px, where that isn't the box (a sector) */
  path: Path2D | null;
  text: string;
}
const props = defineProps<{ boxes: LookBox[] }>();

/** Room for the light around it. */
const GLOW = 10;
const canvases = ref<HTMLCanvasElement[]>([]);
watch(
  [() => props.boxes, canvases],
  () => {
    const round = props.boxes.filter((b) => b.path);
    canvases.value.forEach((c, i) => {
      const b = round[i];
      const ctx = b && c.getContext("2d");
      if (!b || !ctx) return;
      c.width = Math.ceil((b.w + 2 * GLOW) * b.dpr);
      c.height = Math.ceil((b.h + 2 * GLOW) * b.dpr);
      ctx.translate((GLOW - b.x) * b.dpr, (GLOW - b.y) * b.dpr);
      ctx.strokeStyle = ctx.shadowColor = accentHex();
      ctx.lineWidth = 2 * b.dpr;
      ctx.shadowBlur = GLOW * b.dpr;
      ctx.stroke(b.path!);
    });
  },
  { flush: "post", deep: 1 },
);
</script>

<template>
  <template v-for="b in boxes" :key="b.key">
    <canvas v-if="b.path" ref="canvases" class="look-mark round" :style="{ left: `${b.x - GLOW}px`, top: `${b.y - GLOW}px`, width: `${b.w + 2 * GLOW}px`, height: `${b.h + 2 * GLOW}px` }" />
    <div v-else class="look-mark" :style="{ left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px` }" />
    <span v-if="b.text" class="look-tag" :style="{ left: `${b.x + (b.path ? b.w / 2 : 6)}px`, top: `${b.y + b.h - (b.path ? b.h / 2 : 26)}px`, maxWidth: `${Math.max(60, b.w - 12)}px` }">{{ b.text }}</span>
  </template>
</template>
