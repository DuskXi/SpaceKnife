<!-- The inner edge of a plugin's column or strip: dragged it makes that wider, all the way it becomes
     the whole page, and back again. Each plugin has its own size; a double click takes it back to
     what the plugin would like. -->
<script setup lang="ts">
import { computed, ref } from "vue";

import { INSPECTOR_MIN } from "@/lib/inspectorWidth";
import { t } from "@/lib/i18n";
import { clampPlugin, PLUGIN_MIN_HEIGHT, WHOLE } from "@/lib/pluginSize";
import { movePlugin, rememberPlugin, resizePlugin, usualSize, type Where } from "@/state/plugins";
import { get, useApp } from "@/state/store";

const props = defineProps<{ /** the window */ room: { w: number; h: number }; /** the details' width beside it */ details: number }>();
const STEP = 16;

const plugin = useApp((s) => s.plugin);
/** `to`: where the user has dragged it (the plugin may move meanwhile) */
const drag = ref<{ x: number; y: number; at: Where; size: number; to: Where } | null>(null);
/** where the edge is: of the place it is dragged from, also while it is the whole page */
const at = computed(() => drag.value?.at ?? plugin.value?.at ?? "right");
const below = computed(() => at.value === "bottom");
const now = computed(() => {
  const s = plugin.value ? clampPlugin(plugin.value, props.room, props.details) : { width: 0, height: 0 };
  return below.value ? s.height : s.width;
});
const least = computed(() => (below.value ? PLUGIN_MIN_HEIGHT : INSPECTOR_MIN));
const most = computed(() => {
  const s = clampPlugin({ width: 1e5, height: 1e5 }, props.room, props.details);
  return below.value ? s.height : s.width;
});

function apply(size: number, remember: boolean): void {
  const s = clampPlugin({ width: size, height: size }, props.room, props.details);
  resizePlugin(below.value ? { height: s.height } : { width: s.width }, remember);
}

function onPointerDown(e: PointerEvent): void {
  if (e.button !== 0 || !plugin.value) return;
  e.preventDefault();
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  drag.value = { x: e.clientX, y: e.clientY, at: plugin.value.at, size: now.value, to: plugin.value.at };
  document.body.classList.add(below.value ? "row-resizing" : "col-resizing");
}
function onPointerMove(e: PointerEvent): void {
  const d = drag.value;
  if (!d) return;
  const size = d.size + (d.at === "left" ? e.clientX - d.x : d.at === "bottom" ? d.y - e.clientY : d.x - e.clientX);
  const whole = size > WHOLE * (below.value ? props.room.h : props.room.w) && get().plugin!.opens.includes("tab");
  d.to = whole ? "tab" : d.at;
  movePlugin(d.to, false);
  if (!whole) apply(size, false);
}
function end(): void {
  if (!drag.value) return;
  movePlugin(drag.value.to, false);
  drag.value = null;
  document.body.classList.remove("col-resizing", "row-resizing");
  rememberPlugin();
}

const usual = () => usualSize(plugin.value!.id);
const onDoubleClick = () => apply(below.value ? usual().height : usual().width, true);
function onKeyDown(e: KeyboardEvent): void {
  const step = e.shiftKey ? STEP * 4 : STEP;
  const [more, less] = below.value ? ["ArrowUp", "ArrowDown"] : at.value === "left" ? ["ArrowRight", "ArrowLeft"] : ["ArrowLeft", "ArrowRight"];
  const next = e.key === more ? now.value + step : e.key === less ? now.value - step : e.key === "Home" ? least.value : e.key === "End" ? most.value : null;
  if (next == null) return;
  e.preventDefault();
  apply(next, true);
}
</script>

<template>
  <div
    v-if="plugin && (plugin.at !== 'tab' || drag)"
    :class="['col-resizer', { row: below }]"
    role="separator"
    :aria-orientation="below ? 'horizontal' : 'vertical'"
    :aria-label="t('插件的大小')"
    :aria-valuemin="least"
    :aria-valuemax="most"
    :aria-valuenow="now"
    tabindex="0"
    :title="t('拖动调整大小，双击恢复默认')"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="end"
    @pointercancel="end"
    @lostpointercapture="end"
    @dblclick="onDoubleClick"
    @keydown="onKeyDown"
  />
</template>
