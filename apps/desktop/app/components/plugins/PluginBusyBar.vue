<!-- What a plugin says it is at, at the foot of its panel (docs/plugins.md, section 5.7). When it is over
     is just when the user begins to click in the page, so the page doesn't move then: the line stays, with
     nothing in it, until the pointer and the keyboard are elsewhere. What is over in a moment is not shown,
     and what is shown stays for a moment. -->
<script setup lang="ts">
import { onScopeDispose, ref, shallowRef, watch } from "vue";

import PluginProgress from "@/components/plugins/PluginProgress.vue";
import type { PluginBusy } from "@/protocol/generated";
import { keepFoot } from "@/state/plugins";
import { useApp } from "@/state/store";

/** It has to be at it for so long: with the pointer elsewhere, and in the panel. */
const AFTER_MS = 400;
const AFTER_IN_MS = 1000;
const STAYS_MS = 600;
/** At nothing for so long, it is something else that it is at next. */
const ANOTHER_MS = 2000;
/** The same where the user asked it to stop: then it has stopped, and what comes next is what they began.
 *  Nobody sees that and clicks sooner than this; what does come sooner hasn't stopped. */
const BEGUN_MS = 300;

const foot = useApp((s) => !!s.plugin?.foot);
const busy = useApp((s) => (s.plugin?.busy?.bar ? s.plugin.busy : null));
const shown = ref(false);
/** the last of it, for the moment it stays */
const last = shallowRef<PluginBusy | null>(null);
const work = ref(0);
let begun = 0;
let ended = 0;
let asked = false;
let since = 0;
let timer = 0;

/** The pointer is seen somewhere else in the window. Over the plugin's page, which is a view of its
 *  own, and out of the window nothing is heard of it. */
let away = false;
const PANEL = ".plugin-panel";
/** Nobody is about to click in the page, or typing there. */
const left = () => away && document.hasFocus() && !document.activeElement?.closest(PANEL);

/** When the line comes, by what is known now; never while the user is typing in the page: it would
 *  move. (Where the line is there already nothing moves.) */
const due = (b: PluginBusy) => (foot.value ? begun + AFTER_MS : b.typing ? Infinity : begun + (away ? AFTER_MS : AFTER_IN_MS));

function look(): void {
  clearTimeout(timer);
  const b = busy.value;
  const now = Date.now();
  if (!!b === shown.value) {
    if (!b && foot.value && left()) keepFoot(false);
    return;
  }
  const at = b ? due(b) : since + STAYS_MS;
  if (now < at) {
    if (at < Infinity) timer = window.setTimeout(look, at - now);
    return;
  }
  [shown.value, since] = [!!b, now];
  if (b) keepFoot();
  else look();
}
watch(
  busy,
  (b, was) => {
    if (b) last.value = b;
    if (b && !was) {
      begun = Date.now();
      if (ended && begun - ended > (asked ? BEGUN_MS : ANOTHER_MS)) [work.value, asked] = [work.value + 1, false];
    }
    if (!b && was) ended = Date.now();
    look();
  },
  { immediate: true },
);

const stopped = () => void (asked = true);
const moved = (e: PointerEvent) => {
  const was = away;
  away = !(e.target instanceof Element && e.target.closest(PANEL));
  if (away && (!was || (foot.value && !busy.value))) look();
};
const gone = () => void (away = false);
window.addEventListener("pointermove", moved, true);
window.addEventListener("focusin", look);
document.documentElement.addEventListener("pointerleave", gone);
onScopeDispose(() => {
  clearTimeout(timer);
  window.removeEventListener("pointermove", moved, true);
  window.removeEventListener("focusin", look);
  document.documentElement.removeEventListener("pointerleave", gone);
});
</script>

<template>
  <div v-if="foot" :class="['plugin-busy', { on: shown }]">
    <!-- (hidden, not gone: whether it was asked to stop is remembered for as long as it is at the same) -->
    <PluginProgress v-if="last" v-show="shown" :key="work" :busy="last" line @stop="stopped" />
  </div>
</template>
