<!-- For which plugin what the user points to is, where their hand is; and what they drag towards one
     (docs/plugins.md, section 5.5). -->
<script setup lang="ts">
import { nextTick, onScopeDispose, ref, watch } from "vue";

import PluginIcon from "@/components/plugins/PluginIcon.vue";
import { room } from "@/lib/floats";
import { t } from "@/lib/i18n";
import { quoteTo, takers } from "@/state/quote";
import { set, useApp } from "@/state/store";

const wanted = useApp((s) => s.quoteMenu);
const dragged = useApp((s) => s.quoteDrag);
const all = useApp((s) => takers(s, s.quoteMenu?.quote.viewId ?? null));
const box = ref<HTMLElement | null>(null);
const pos = ref({ left: 0, top: 0 });

const close = () => wanted.value && set({ quoteMenu: null });
const away = (e: Event) => box.value?.contains(e.target as Node) || close();
watch(wanted, async (w) => {
  const change = w ? window.addEventListener : window.removeEventListener;
  change("mousedown", away, true);
  change("blur", close);
  change("resize", close);
  await nextTick();
  if (!w || !box.value) return;
  const ours = room();
  const { offsetWidth: wide, offsetHeight: high } = box.value;
  pos.value = { left: Math.max(ours.left + 4, Math.min(w.x, ours.right - wide - 4)), top: Math.max(4, Math.min(w.y, ours.bottom - high - 4)) };
  box.value.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
});
onScopeDispose(() => {
  window.removeEventListener("mousedown", away, true);
  window.removeEventListener("blur", close);
  window.removeEventListener("resize", close);
});

function onKey(e: KeyboardEvent): void {
  const buttons = [...(box.value?.querySelectorAll<HTMLElement>("button") ?? [])];
  const at = buttons.indexOf(document.activeElement as HTMLElement);
  if (e.key === "Escape") close();
  else if (e.key === "ArrowDown" || e.key === "ArrowUp") buttons[(at + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
  else return;
  e.preventDefault();
  e.stopPropagation();
}
</script>

<template>
  <div v-if="wanted" ref="box" class="ctxmenu quote-menu" role="menu" :aria-label="t('引用到哪个插件')" :style="{ left: `${pos.left}px`, top: `${pos.top}px` }" @keydown="onKey" @contextmenu.prevent>
    <button v-for="p in all" :key="p.id" role="menuitem" class="cm-item" @click="quoteTo(p.id, wanted.quote)">
      <span class="cm-icon"><PluginIcon :icon="p.icon" mark /></span>
      <span class="flex">{{ t("引用到「{name}」", { name: p.name }) }}</span>
    </button>
  </div>
  <div v-if="dragged" :class="['quote-chip', { over: dragged.over }]" aria-hidden="true" :style="{ left: `${dragged.x + 14}px`, top: `${dragged.y + 14}px` }">{{ dragged.what || t("这一块") }}</div>
</template>
