<!-- The title bar of a plugin's page: dragged, it shows the places the page can be, and the page goes
     to the one it is let go over. -->
<script setup lang="ts">
import { computed, onScopeDispose, ref } from "vue";

import { whereText } from "@/lib/plugins";
import { movePlugin, type Where } from "@/state/plugins";
import { useApp } from "@/state/store";

const plugin = useApp((s) => s.plugin);
/** the window's main part while the title is dragged */
const area = ref<DOMRect | null>(null);
const over = ref<Where | "">("");
let from: { x: number; y: number } | null = null;

// (fractions of the main part: left, top, width, height)
const ZONES: Record<Where, [number, number, number, number]> = { left: [0, 0, 0.22, 1], right: [0.78, 0, 0.22, 1], bottom: [0.22, 0.7, 0.56, 0.3], tab: [0.22, 0, 0.56, 0.7] };
const pct = (n: number) => `${n * 100}%`;
const zones = computed(() =>
  (plugin.value?.opens ?? []).map((at) => {
    const [x, y, w, h] = ZONES[at];
    return { at, style: { left: pct(x), top: pct(y), width: `calc(${pct(w)} - 8px)`, height: `calc(${pct(h)} - 8px)` } };
  }),
);

function zoneAt(x: number, y: number): Where | "" {
  const r = area.value!;
  const [fx, fy] = [(x - r.left) / r.width, (y - r.top) / r.height];
  const found = zones.value.find(({ at }) => {
    const [zx, zy, w, h] = ZONES[at];
    return fx >= zx && fx <= zx + w && fy >= zy && fy <= zy + h;
  });
  return found?.at ?? "";
}

const onKey = (e: KeyboardEvent): void => {
  if (e.key !== "Escape") return;
  e.preventDefault();
  e.stopPropagation();
  end();
};
function end(): void {
  from = null;
  area.value = null;
  over.value = "";
  window.removeEventListener("keydown", onKey, true);
}
onScopeDispose(end);

function onPointerDown(e: PointerEvent): void {
  if (e.button !== 0 || (e.target as Element).closest("button, .menu") || (plugin.value?.opens.length ?? 0) < 2) return;
  from = { x: e.clientX, y: e.clientY };
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
}
function onPointerMove(e: PointerEvent): void {
  if (!from) return;
  if (!area.value) {
    if (Math.hypot(e.clientX - from.x, e.clientY - from.y) < 6) return; // a click, not a drag
    area.value = document.querySelector(".app-main")?.getBoundingClientRect() ?? null;
    if (!area.value) return;
    window.addEventListener("keydown", onKey, true);
  }
  over.value = zoneAt(e.clientX, e.clientY);
}
function onPointerUp(): void {
  const to = over.value;
  end();
  if (to) movePlugin(to);
}
</script>

<template>
  <div class="plugin-placer" @pointerdown="onPointerDown" @pointermove="onPointerMove" @pointerup="onPointerUp" @pointercancel="end" @lostpointercapture="end">
    <slot />
    <Teleport to="body">
      <div v-if="area" class="plugin-zones" aria-hidden="true" :style="{ left: `${area.left}px`, top: `${area.top}px`, width: `${area.width}px`, height: `${area.height}px` }">
        <div v-for="z in zones" :key="z.at" :class="['plugin-zone', { on: over === z.at }]" :style="z.style">{{ whereText(z.at) }}</div>
      </div>
    </Teleport>
  </div>
</template>
