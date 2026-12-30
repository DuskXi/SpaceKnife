<!-- The control of a setting that is chosen by its look (「类别的配色」, 「标记的样子」): a row for each
     choice with a sample of it. The sample has the colours of the picture, the user's own included,
     from the functions that paint it, in the theme on screen. -->
<script setup lang="ts">
import { computed } from "vue";

import { themeColor, userColor } from "@/lib/classes";
import { familyOf, foldsOf, hexOfRgb, mixHex, tintOf } from "@/lib/classShades";
import { t } from "@/lib/i18n";
import type { SettingValue } from "@/lib/settingsPages";
import { type ClassScheme, palette, paletteOf, SCHEME_KEY } from "@/lib/theme";
import type { SettingMeta } from "@/protocol/generated";
import { useApp } from "@/state/store";
import { labelColors, rgba } from "@/treemap/paint";
import { alsoText, barColor, inkColors, type KnownMark, lightColors } from "@/visual/known";

const props = defineProps<{ meta: SettingMeta; value: SettingValue | undefined; disabled: boolean; describedBy: string }>();
const emit = defineEmits<{ save: [value: SettingValue] }>();

const theme = useApp((s) => s.theme);
const vocab = useApp((s) => s.vocab);

/** Four classes, each as in a picture: two groups' files, a folded folder, and small ones in a folder
 * that is all of it. */
const SHOWN = ["image", "exec", "data", "game"];
interface Part {
  id: string;
  ground: string;
  files: string[];
  folded: string;
  small: string;
}
function partsOf(scheme: ClassScheme): Part[] {
  const T = paletteOf(scheme).treemap;
  return SHOWN.map((id) => {
    const c = vocab.value?.classes.find((x) => x.id === id);
    const own = c ? userColor(c) : "";
    const base = own || (T.class as Record<string, string>)[id] || themeColor(id)!;
    const family = familyOf(id, base, !!own, scheme);
    const files = [family[0]!, family[1]!];
    if (scheme === "several") return { id, ground: T.level[2].bg, files, folded: tintOf(T.collapsed, family[2]!), small: tintOf(T.collapsed, family[3]!) };
    const fold = foldsOf(id, base, !!own, scheme)[0]!;
    return { id, ground: mixHex(T.level[2].bg, fold, 0.25), files, folded: fold, small: mixHex(T.collapsed, fold, 0.6) };
  });
}

/** A folder's header as it is drawn with each mark. */
const header = computed(() => {
  void theme.value;
  const T = palette().treemap;
  const ground = rgba(T.level[1].headerBg);
  const [a, b, c] = lightColors().map(hexOfRgb) as [string, string, string];
  const light = `linear-gradient(90deg, ${a}, ${b} 45%, ${c}00)`;
  const words = (mark: KnownMark) => {
    const also = alsoText("", "", ground, T.level[1].headerText, mark === "light" ? undefined : mark);
    return also.inks ? { backgroundImage: `linear-gradient(90deg, ${inkColors().join(", ")})`, color: "transparent", backgroundClip: "text" } : { color: also.color };
  };
  return { bg: T.level[1].headerBg, border: T.level[1].border, name: T.level[1].headerText, size: T.level[1].headerSub, light, words, bar: barColor({ name: "", part: "whole", power: 1, mark: "bar" }, ground, T.level[1].headerText) };
});

const isColors = computed(() => props.meta.key === SCHEME_KEY);
const choices = computed(() => {
  void theme.value;
  return props.meta.options.map((o) => ({ ...o, parts: isColors.value ? partsOf(o.value as ClassScheme) : [], mark: o.value as KnownMark }));
});
const inkOf = (hex: string) => labelColors(rgba(hex))[0];

function onKey(e: KeyboardEvent, i: number): void {
  const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
  if (!step || props.disabled) return;
  e.preventDefault();
  const all = choices.value;
  const next = all[(i + step + all.length) % all.length]!;
  emit("save", next.value);
  ((e.currentTarget as HTMLElement).parentElement?.children[all.indexOf(next)] as HTMLElement | undefined)?.focus();
}
</script>

<template>
  <div class="set-looks" role="radiogroup" :aria-label="meta.name" :aria-describedby="describedBy">
    <button
      v-for="(o, i) in choices"
      :key="String(o.value)"
      role="radio"
      :aria-checked="value === o.value"
      :tabindex="value === o.value ? 0 : -1"
      :class="['set-look', { on: value === o.value }]"
      :disabled="disabled"
      :title="disabled && meta.reason ? meta.reason : undefined"
      @click="value !== o.value && emit('save', o.value)"
      @keydown="onKey($event, i)"
    >
      <span class="sl-dot" aria-hidden="true" />
      <span class="sl-name">{{ o.label }}</span>
      <span v-if="isColors" class="sl-map" aria-hidden="true">
        <span v-for="p in o.parts" :key="p.id" class="sl-part" :style="{ background: p.ground }">
          <span class="file" :style="{ background: p.files[0], color: inkOf(p.files[0]!) }" />
          <span class="file two" :style="{ background: p.files[1] }" />
          <span class="fold" :style="{ background: p.folded }" />
          <span v-for="n in 6" :key="n" class="tiny" :style="{ background: p.small }" />
        </span>
      </span>
      <span v-else class="sl-header" aria-hidden="true" :style="{ background: header.bg, borderColor: header.border }">
        <span v-if="o.mark === 'bar'" class="bar" :style="{ background: header.bar }" />
        <span :style="{ color: header.name }">Steam</span>
        <span class="mono" :style="{ color: header.size }">347 GB</span>
        <span class="words" :style="header.words(o.mark)">{{ t("Steam 游戏库") }}</span>
        <span v-if="o.mark === 'light'" class="light" :style="{ background: header.light }" />
      </span>
    </button>
  </div>
</template>
