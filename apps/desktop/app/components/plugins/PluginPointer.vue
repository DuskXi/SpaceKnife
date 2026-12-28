<!-- A plugin points at a part of the window (docs/plugins.md, section 5.2): a ring around it, and
     the plugin's words beside it, said to be its. It takes no focus and goes with the next click. -->
<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from "vue";

import { t } from "@/lib/i18n";
import { set, useApp } from "@/state/store";

const STAYS_MS = 20_000;
const WIDTH = 280;
const pointing = useApp((s) => s.pointing);
const box = ref<{ x: number; y: number; w: number; h: number } | null>(null);
let timer = 0;

function place(): void {
  const e = pointing.value ? document.querySelector(`[data-point="${pointing.value.at}"]`) : null;
  const r = e?.getBoundingClientRect();
  box.value = r && r.width > 0 ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
}
watch(
  pointing,
  (now) => {
    place();
    requestAnimationFrame(place); // the line above the picture may only be coming
    clearTimeout(timer);
    if (now) timer = window.setTimeout(() => set({ pointing: null }), STAYS_MS);
  },
  { flush: "post" },
);
window.addEventListener("resize", place);
onScopeDispose(() => {
  clearTimeout(timer);
  window.removeEventListener("resize", place);
});

const bubble = computed(() => {
  const b = box.value;
  if (!b) return {};
  // not over the plugin's page (which would be hidden meanwhile) nor over the way back
  const page = document.querySelector(".plugin-column")?.getBoundingClientRect();
  const line = document.querySelector(".plugin-moved")?.getBoundingClientRect();
  const right = page && page.width > 0 ? page.left : window.innerWidth;
  const left = Math.max(8, Math.min(b.x + b.w / 2 - WIDTH / 2, right - WIDTH - 8));
  const below = b.y + b.h < window.innerHeight / 2;
  const top = Math.max(b.y + b.h + 12, line && line.height > 0 ? line.bottom + 8 : 0);
  return { left: `${left}px`, width: `${WIDTH}px`, ...(below ? { top: `${top}px` } : { bottom: `${window.innerHeight - b.y + 12}px` }) };
});
// beside the basket only the program speaks: nobody is told there to delete anything
const words = computed(() => {
  const p = pointing.value;
  if (!p) return "";
  if (p.at === "basket") return t("放进删除篮的东西在这里");
  if (p.at === "details") return t("选中的东西，详情在这里");
  return p.note ? t("插件「{name}」说：{note}", { name: p.by.name, note: p.note }) : t("插件「{name}」指的是这里", { name: p.by.name });
});
</script>

<template>
  <template v-if="pointing && box">
    <div class="plugin-ring" aria-hidden="true" :style="{ left: `${box.x - 4}px`, top: `${box.y - 4}px`, width: `${box.w + 8}px`, height: `${box.h + 8}px` }" />
    <div class="plugin-bubble" role="status" :style="bubble">{{ words }}</div>
  </template>
</template>
