<!-- A plugin's icon as a still picture of a fixed size: an SVG file may move, and could be drawn as
     one of the program's own signs, so it is painted once and the mark of a plugin lies on it
     (docs/plugins.md, section 5.3). -->
<script setup lang="ts">
import { ref, watch } from "vue";

import Icon from "@/components/ui/Icon.vue";

const props = withDefaults(defineProps<{ icon: string; size?: number; /** outside of what says "plugin" anyway */ mark?: boolean }>(), { size: 16 });
const canvas = ref<HTMLCanvasElement | null>(null);
const bad = ref(false);

watch(
  [() => props.icon, () => props.size, canvas],
  () => {
    const c = canvas.value;
    const { icon, size } = props;
    if (!c || !icon) return;
    bad.value = false;
    const img = new Image();
    img.onload = () => {
      if (icon !== props.icon || c !== canvas.value) return;
      const g = c.getContext("2d");
      if (!g) return void (bad.value = true);
      const px = size * 2; // sharp on a screen at 200 %
      c.width = c.height = px;
      const [w, h] = [img.naturalWidth || 1, img.naturalHeight || 1];
      const scale = px / Math.max(w, h);
      g.drawImage(img, (px - w * scale) / 2, (px - h * scale) / 2, w * scale, h * scale);
    };
    img.onerror = () => void (bad.value = true);
    img.src = icon;
  },
  { immediate: true, flush: "post" },
);
</script>

<template>
  <span class="plugin-icon" :style="{ width: `${size}px`, height: `${size}px` }" aria-hidden="true">
    <canvas v-if="icon && !bad" ref="canvas" :style="{ width: `${size}px`, height: `${size}px` }" />
    <Icon v-else name="plugin" :size="size" />
    <span v-if="mark && icon && !bad" class="plugin-mark"><Icon name="plugin" :size="8" :stroke-width="2.5" /></span>
  </span>
</template>
