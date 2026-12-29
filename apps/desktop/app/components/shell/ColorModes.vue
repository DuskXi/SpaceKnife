<!-- The toolbar's colour modes 「类别｜扁平｜时间｜分支」 (UI-MAIN-20). Hovering or focusing one shows its
     legend (ColorLegendTip): after a short pause the first time, at once while moving between them.
     A right-click opens the settings where that mode's colours are set (lib/colorLegend.ts). Beside
     「类别」, while it is on, 「类别粗细」 (UI-MAIN-70).

     A legend with rows that light their blocks (all but 「扁平」) stays while the pointer is on it. From
     the keyboard ↓ on the mode goes into it, Esc and leaving it with Tab close it. -->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";

import ClassCells from "@/components/classes/ClassCells.vue";
import Icon from "@/components/ui/Icon.vue";
import { legendSettings } from "@/lib/colorLegend";
import { t } from "@/lib/i18n";
import { colorLabel } from "@/lib/toolbar";
import type { ViewState } from "@/protocol/generated";
import { openSettingsTab, setViewSettings } from "@/state/actions";
import { useApp } from "@/state/store";
import { COLOR_MODES, type ColorModeName } from "@/state/visuals";

import ColorLegendTip from "./ColorLegendTip.vue";

const props = defineProps<{ viewId: string; st: ViewState }>();

/** before the first legend shows; and how long one stays after the pointer left, so that moving on
 * to the next mode changes it instead of closing and opening it again */
const SHOW_DELAY = 350;
const HIDE_DELAY = 120;
const legendMode = ref<ColorModeName | null>(null);
const anchor = ref<HTMLElement | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;
const leveled = useApp((s) => s.classTree !== null);
const cells = computed(() => leveled.value && props.st.color_mode === "class" && !props.st.compare);

function show(m: ColorModeName, now = false): void {
  clearTimeout(timer);
  if (now || legendMode.value) legendMode.value = m;
  else timer = setTimeout(() => (legendMode.value = m), SHOW_DELAY);
}

/** the legend is used from the keyboard: it stays though the pointer is elsewhere */
const keys = ref(false);
const focusIn = () => keys.value && !!document.activeElement?.closest(".legend-tip") && !!anchor.value?.contains(document.activeElement);
function hide(now = false): void {
  clearTimeout(timer);
  if (now || !legendMode.value) legendMode.value = null;
  else if (!focusIn()) timer = setTimeout(() => (legendMode.value = null), HIDE_DELAY);
}

/** From the mode to the right, as far as the window goes: what is pointed at in it lights blocks of the
 * picture, and there it lies mostly over the side panel instead. */
const EDGE = 8;
const place = ref<{ left: string; right: string } | undefined>();
watch(
  legendMode,
  (m) => {
    const a = anchor.value;
    const tip = a?.querySelector<HTMLElement>(".legend-tip");
    const from = a?.querySelector<HTMLElement>(`[data-mode="${m}"]`);
    if (!a || !tip || !from) return void (place.value = undefined);
    const left = Math.max(EDGE, Math.min(from.getBoundingClientRect().left, window.innerWidth - EDGE - tip.offsetWidth));
    place.value = { left: `${left - a.getBoundingClientRect().left}px`, right: "auto" };
  },
  { flush: "post" },
);

function colorSettings(m: ColorModeName): void {
  hide(true);
  openSettingsTab(legendSettings(m));
}

/** ↓ on a mode: into its legend; 「类别」: at the slider. */
async function enter(m: ColorModeName): Promise<void> {
  keys.value = true;
  show(m, true);
  await nextTick();
  anchor.value?.querySelector<HTMLElement>(".legend-tip input, .legend-tip button, .legend-tip [tabindex]")?.focus();
}
function leave(): void {
  const m = legendMode.value ?? "class";
  hide(true);
  anchor.value?.querySelector<HTMLElement>(`[data-mode="${m}"]`)?.focus();
  hide(true); // the button's own focus shows it again
}

onBeforeUnmount(() => clearTimeout(timer));
</script>

<template>
  <div ref="anchor" class="legend-anchor" data-point="colors">
    <div class="segmented" role="radiogroup" :aria-label="t('配色')">
      <span class="seg-icon"><Icon name="palette" :size="14" /></span>
      <template v-for="m in COLOR_MODES" :key="m">
        <button
          role="radio"
          :data-mode="m"
          :aria-checked="st.color_mode === m"
          :aria-describedby="legendMode === m && m !== 'class' ? 'sk-color-legend' : undefined"
          :aria-expanded="m === 'class' ? legendMode === m : undefined"
          :class="{ on: st.color_mode === m, joined: cells && m === 'class' }"
          @click="setViewSettings(viewId, { color_mode: m })"
          @contextmenu.prevent="colorSettings(m)"
          @mouseenter="show(m)"
          @mouseleave="hide()"
          @focus="show(m, true)"
          @blur="hide()"
          @keydown.esc="hide(true)"
          @keydown.down.prevent="m !== 'flat' && enter(m)"
        >
          {{ colorLabel(m) }}
        </button>
        <ClassCells v-if="cells && m === 'class'" @mouseenter="show('class')" @mouseleave="hide()" />
      </template>
    </div>
    <ColorLegendTip v-if="legendMode" id="sk-color-legend" :style="place" :mode="legendMode" :view-id="viewId" @mouseenter="legendMode !== 'flat' && show(legendMode)" @mouseleave="hide()" @focusin="show(legendMode, true)" @focusout="hide()" @keydown="keys = true" @pointerdown="keys = false" @keydown.esc.stop="leave" />
  </div>
</template>
