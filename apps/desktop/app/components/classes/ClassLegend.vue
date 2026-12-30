<!-- The legend of 「类别」 (UI-MAIN-20, UI-VZ-35): the slider, then what the colours in the picture
     stand for. At 「粗」 the ten classes; at 「中」 and 「细」 a class to a line with what is in it. A
     filled swatch: the colour stands for that; an empty one: it has none of its own. A click on a
     class looks at it alone, once more goes back. Every row says what it stands for: `data-class`
     with `data-level` (1 a class, 2 a group, 3 a kind; ClassTree.index takes both), and lights it in
     the picture while the pointer or the keyboard is on it (UI-VZ-38). -->
<script setup lang="ts">
import { computed } from "vue";

import ClassSlider from "@/components/classes/ClassSlider.vue";
import Icon from "@/components/ui/Icon.vue";
import Kbd from "@/components/ui/Kbd.vue";
import { useClassTotals } from "@/composables/useClassTotals";
import { colorOf } from "@/lib/classes";
import { legendOf } from "@/lib/classLegend";
import { colorLegend, MIXED } from "@/lib/colorLegend";
import { fmtSize } from "@/lib/format";
import { t } from "@/lib/i18n";
import { pageName } from "@/lib/settingsPages";
import { classScheme, palette } from "@/lib/theme";
import { vPoint } from "@/lib/vPoint";
import { openSettingsTab } from "@/state/actions";
import { lookOnlyAt, shadesFor } from "@/state/classLevel";
import { useApp } from "@/state/store";

const props = defineProps<{ viewId: string }>();
/** Shares of a class named without a colour of their own; the rest are counted. */
const REST = 4;

const vocab = useApp((s) => s.vocab);
const leveled = useApp((s) => s.classTree !== null);
const only = useApp((s) => s.views[props.viewId]?.onlyClass ?? null);
const theme = useApp((s) => s.theme);
const scheme = computed(classScheme);
const shades = useApp((s) => {
  const f = s.views[props.viewId]?.frame;
  const now = (void s.theme, f ? shadesFor(props.viewId, f, s) : null);
  // (at 「粗」 there are the ten classes and nothing in them)
  return now && now.level > 1 ? now : null;
});
const legend = computed(() => (void theme.value, colorLegend("class", vocab.value, null)));
const classes = computed(() => (void theme.value, (vocab.value?.classes ?? []).map((c) => ({ id: c.id, name: c.name, color: colorOf(c) }))));
const collapsed = computed(() => (void theme.value, palette().treemap.collapsed));
/** How much of each class there is, counted file by file as on the 「类别」 page: the blocks of the
 * picture are coloured by what most of them is, and their sum would be another number. */
const totals = useClassTotals(() => (shades.value ? props.viewId : ""));
const rows = computed(() => {
  const sum = totals.value;
  const list = (shades.value ? legendOf(shades.value) : []).map((c) => {
    const own = c.items.filter((x) => x.own);
    const rest = c.items.filter((x) => !x.own);
    return { ...c, total: sum?.get(c.id) ?? null, own, rest: rest.slice(0, REST), more: Math.max(0, rest.length - REST) };
  });
  return sum ? list.sort((a, b) => Number(b.id === only.value) - Number(a.id === only.value) || (b.total ?? 0) - (a.total ?? 0)) : list;
});
/** The filled swatches below: what the title says can be counted there. */
const count = computed(() => rows.value.reduce((n, c) => n + c.own.length + (c.mixed ? 1 : 0), 0));
const onlyName = computed(() => classes.value.find((c) => c.id === only.value)?.name ?? "");
const say = (id: string, name: string) => (only.value === id ? t("看回所有类别") : t("只看「{name}」：它里面的按不同颜色分开，别的变灰", { name }));
</script>

<template>
  <div class="lt-head">
    <div class="lt-title">{{ legend.title }}</div>
    <button v-if="only" class="lt-only" @click="lookOnlyAt(viewId, null)">{{ t("只看「{name}」", { name: onlyName }) }}<Icon name="close" :size="11" /></button>
    <span v-else-if="shades" class="lt-count">{{ t("这幅图用了 {n} 种颜色", { n: count }) }}</span>
  </div>
  <ClassSlider v-if="leveled" />
  <div v-else class="lt-lead muted">{{ legend.lead }}</div>
  <div v-if="!shades" class="lt-rows two">
    <component :is="leveled ? 'button' : 'div'" v-for="c in classes" :key="c.id" v-point="{ view: viewId, cls: c.id, color: c.color }" class="lt-row" :data-class="c.id" data-level="1" :title="leveled ? say(c.id, c.name) : undefined" @click="leveled && lookOnlyAt(viewId, c.id)">
      <span class="swatch" :style="{ background: c.color }" />
      <span class="lt-label">{{ c.name }}</span>
    </component>
    <div class="lt-row wide"><span class="swatch" :style="{ background: collapsed }" /><span class="lt-label">{{ MIXED() }}</span></div>
  </div>
  <div v-else class="lt-tree">
    <div v-for="c in rows" :key="c.id" v-point="{ view: viewId, cls: c.id, color: c.color }" :class="['lt-group', { off: only && only !== c.id }]" :data-class="c.id" data-level="1">
      <button class="lt-top" :aria-pressed="only === c.id" :title="say(c.id, c.name)" @click="lookOnlyAt(viewId, c.id)">
        <span class="lt-name">{{ c.name }}</span>
        <span class="mono">{{ c.total === null ? "" : fmtSize(c.total) }}</span>
      </button>
      <div class="lt-kids">
        <template v-if="only && only !== c.id"><span class="lt-kid"><span class="swatch" :style="{ background: c.items[0]?.color ?? c.mixed ?? c.color }" />{{ t("灰的") }}</span></template>
        <template v-else>
          <span v-for="k in c.own" :key="k.node" v-point="{ view: viewId, cls: k.id, color: k.color }" class="lt-kid" :data-class="k.id" :data-level="k.level"><span class="swatch" :style="{ background: k.color }" />{{ k.name }}</span>
          <span v-if="c.mixed" class="lt-kid"><span class="swatch" :style="{ background: c.mixed }" />{{ t("几种混着的文件夹") }}</span>
          <span v-for="k in c.rest" :key="k.node" v-point="{ view: viewId, cls: k.id, color: k.color }" class="lt-kid rest" :data-class="k.id" :data-level="k.level"><span class="swatch hollow" :style="{ color: k.color }" />{{ k.name }}</span>
          <span v-if="c.more" class="lt-kid rest">{{ t("还有 {n} 种", { n: c.more }) }}</span>
        </template>
      </div>
    </div>
  </div>
  <div class="lt-note muted">
    <template v-if="scheme !== 'several' && !only">
      {{ shades ? t("一类只有一种颜色，用深浅分；空心的和别的合用。") : "" }}{{ t("小块用大类的颜色：在同一类的文件夹里跟着周围走，在别处退成灰的。") }}
    </template>
    <template v-else>{{ shades ? t("占得多的先有自己的颜色；空心的没有，和别的合用。折叠的文件夹里八成以上是同一种或同一大类时，带一点那种颜色。") : legend.notes[0] }}</template>
    {{ leveled ? t("点一个大类只看它。") : "" }}
  </div>
  <div class="lt-hint">
    <template v-if="leveled"><Kbd>Shift+C</Kbd><span>{{ t("粗细") }}</span><span>·</span></template>
    <Kbd>C</Kbd><span>{{ t("切换配色") }}</span>
    <button class="lt-link" @click="openSettingsTab(legend.settings)">{{ t("「{page}」设置", { page: pageName(legend.settings) }) }}</button>
  </div>
</template>
