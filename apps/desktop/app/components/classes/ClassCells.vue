<!-- 「类别粗细」 in the toolbar (UI-MAIN-70): the same square in one, four and nine parts, beside
     「类别」 while the picture is coloured by class. One slider for pointer and keyboard: ← → a step,
     Home / End to the ends; Shift+C anywhere in the window. Nothing moves in it, the plate under the
     cell that is on fades over (nothing that moves in WebView2's toolbars, styles/app.css). -->
<script setup lang="ts">
import { computed, ref } from "vue";

import { classCounts, levelHint, levelName } from "@/lib/classLevels";
import { t } from "@/lib/i18n";
import { CLASS_LEVELS, type ClassLevel } from "@/lib/classTree";
import { classLevel, setClassLevel, stepClassLevel } from "@/state/classLevel";
import { useApp } from "@/state/store";

const level = useApp((s) => classLevel(s));
const counts = useApp((s) => classCounts(s.classTree));
const no = computed(() => CLASS_LEVELS.indexOf(level.value));
const box = ref<HTMLElement | null>(null);

/** One, four, nine parts: how far apart they are and how large. */
const CELLS: Record<ClassLevel, { n: number; step: number; side: number; r: number }> = {
  coarse: { n: 1, step: 11, side: 11, r: 2 },
  medium: { n: 2, step: 6, side: 5, r: 1 },
  fine: { n: 3, step: 4, side: 3, r: 0.6 },
};

function onKey(e: KeyboardEvent): void {
  const act = { ArrowLeft: () => stepClassLevel(-1), ArrowDown: () => stepClassLevel(-1), ArrowRight: () => stepClassLevel(1), ArrowUp: () => stepClassLevel(1), Home: () => setClassLevel("coarse"), End: () => setClassLevel("fine") }[e.key];
  if (!act || e.ctrlKey || e.altKey || e.metaKey) return;
  e.preventDefault();
  e.stopPropagation();
  act();
}
function toPointer(e: PointerEvent): void {
  const r = box.value!.getBoundingClientRect();
  const at = Math.floor(((e.clientX - r.left) / r.width) * CLASS_LEVELS.length);
  setClassLevel(CLASS_LEVELS[Math.max(0, Math.min(CLASS_LEVELS.length - 1, at))]!);
}
function onDown(e: PointerEvent): void {
  if (e.button !== 0) return;
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  toPointer(e);
}
</script>

<template>
  <div
    ref="box"
    class="class-cells"
    role="slider"
    tabindex="0"
    :aria-label="t('类别粗细')"
    aria-valuemin="1"
    aria-valuemax="3"
    :aria-valuenow="no + 1"
    :aria-valuetext="`${levelName(level)} · ${levelHint(level, counts)}`"
    @keydown="onKey"
    @pointerdown="onDown"
    @pointermove="(e) => e.buttons & 1 && toPointer(e)"
  >
    <span v-for="l in CLASS_LEVELS" :key="l" :class="{ on: l === level }">
      <svg viewBox="0 0 11 11" width="11" height="11" aria-hidden="true">
        <rect
          v-for="k in CELLS[l].n ** 2"
          :key="k"
          :x="((k - 1) % CELLS[l].n) * CELLS[l].step"
          :y="Math.floor((k - 1) / CELLS[l].n) * CELLS[l].step"
          :width="CELLS[l].side"
          :height="CELLS[l].side"
          :rx="CELLS[l].r"
        />
      </svg>
    </span>
  </div>
</template>
