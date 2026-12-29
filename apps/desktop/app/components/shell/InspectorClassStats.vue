<!-- 「类别」 (UI-MAIN-65): the scope's make-up as one stacked bar, then a row per class. With the class
     tree (UI-VZ-35) 「类别粗细」 decides how far down the rows go: a class opens to its groups, at
     「细」 a group to its kinds; the colours are the ones in the picture, an empty swatch has none of
     its own. SpaceKnife's own classes are niche: listed only when they hold a real share of the
     scope, the rest behind 「显示全部类别」. -->
<script setup lang="ts">
import { computed, reactive, ref } from "vue";

import ClassSlider from "@/components/classes/ClassSlider.vue";
import Icon from "@/components/ui/Icon.vue";
import PlaceMark from "@/components/ui/PlaceMark.vue";
import { amountsOf, type AmountNode, levelNo } from "@/lib/classTree";
import { fmtCount, fmtInt, fmtShare, fmtSize } from "@/lib/format";
import { byLang, t } from "@/lib/i18n";
import { nodeMarks } from "@/lib/places";
import { type Point, vPoint } from "@/lib/vPoint";
import type { ClassStat, TreeSummaryResult } from "@/protocol/generated";
import { filterByClass } from "@/state/actions";
import { classLevel, colorsOf, shadesFor } from "@/state/classLevel";
import { takers } from "@/state/quote";
import { get, readFlag, set, useApp, writeFlag } from "@/state/store";

const NICHE = new Set(["code", "data"]);
const NICHE_SHARE = 0.02;
const NICHE_BYTES = 8 * 2 ** 30;
const ALL_KEY = "sk.classStatsAll";
/** Rows open by themselves: the largest classes, and the largest group in each. */
const OPEN_CLASSES = 2;

defineOptions({ inheritAttrs: false });
const props = defineProps<{ s: TreeSummaryResult; viewId: string; className: (id: string) => string }>();

/** A class, a group or a kind. */
interface Row {
  key: string;
  /** what `:class:` takes, and what the row is lit by */
  id: string;
  name: string;
  depth: 0 | 1 | 2;
  files: number;
  bytes: number;
  color: string;
  /** the colour stands for it */
  own: boolean;
  minor: boolean;
  /** null: nothing in it to open */
  open: boolean | null;
  /** the bar of a class, in the colours of what is in it */
  parts: { key: string; bytes: number; color: string }[];
  about: string;
}

const vocab = useApp((st) => st.vocab);
const tree = useApp((st) => st.classTree);
const level = useApp((st) => classLevel(st));
const shades = useApp((st) => {
  const f = st.views[props.viewId]?.frame;
  return void st.theme, f ? shadesFor(props.viewId, f, st) : null;
});
const colors = useApp((st) => (void st.theme, colorsOf(props.viewId, st)));
const all = ref(readFlag(ALL_KEY, false));
/** the class, group or kind the pointer or the keyboard is on */
const hot = ref<string | null>(null);
/** What a row stands for in the picture (UI-VZ-38): only within this folder. */
const inPicture = (id: string, color: string, name?: string): Point => ({ view: props.viewId, name, cls: id, nodes: [props.s.node.id], generation: props.s.generation, color });

const total = computed(() => props.s.classes.reduce((a, c) => a + c.bytes, 0));
const files = computed(() => props.s.classes.reduce((a, c) => a + c.files, 0));
const minor = (c: Pick<ClassStat, "class_id" | "bytes">) => NICHE.has(c.class_id) && c.bytes < NICHE_SHARE * total.value && c.bytes < NICHE_BYTES;
const folded = computed(() => props.s.classes.filter(minor));
/** The groups and kinds of each class, by its id; none at 「粗」, and from a backend without them. */
const inside = computed(() => {
  const out = new Map<string, AmountNode>();
  const levels = props.s.levels;
  if (tree.value && levels && levels.version === tree.value.version && level.value !== "coarse")
    for (const n of amountsOf(tree.value, levels)) out.set(tree.value.at(n.node)!.id, n);
  return out;
});

const opened = reactive(new Map<string, boolean>());
const isOpen = (key: string, first: boolean) => opened.get(key) ?? first;
const flip = (r: Row) => opened.set(r.key, !r.open);

const rows = computed<Row[]>(() => {
  const deep = levelNo(level.value);
  const tr = tree.value;
  // one that holds a single thing stands for that, and has its colour (「压缩包」 with nothing but disks)
  const only = (n: AmountNode): AmountNode => (n.kids.length === 1 && tr!.at(n.kids[0]!.node)!.level <= deep ? only(n.kids[0]!) : n);
  const color = (n: AmountNode) => colors.value.hex(only(n).node);
  const own = (n: AmountNode) => !shades.value || shades.value.own.has(n.node) || n.kids.some((k) => shades.value!.own.has(k.node));
  const out: Row[] = [];
  props.s.classes
    .filter((c) => all.value || !minor(c))
    .forEach((c, i) => {
      const id = c.class_id;
      const whole = inside.value.get(id);
      const groups = whole?.kids ?? [];
      // a class of one group (at 「细」: of one kind) has nothing to open
      const more = groups.length > 1 || (deep === 3 && (groups[0]?.kids.length ?? 0) > 1);
      const open = more ? isOpen(id, i < OPEN_CLASSES) : null;
      const parts = groups.length ? groups.map((g) => ({ key: String(g.node), bytes: g.bytes, color: color(g) })) : [{ key: id, bytes: c.bytes, color: colors.value.top(id) }];
      out.push({ key: id, id, name: props.className(id), depth: 0, files: c.files, bytes: c.bytes, color: whole ? color(whole) : colors.value.top(id), own: true, minor: minor(c), open, parts, about: describe(c) });
      if (!open || !tr) return;
      groups.forEach((g, j) => {
        const n = tr.at(g.node)!;
        const kinds = deep === 3 && g.kids.length > 1;
        const at = kinds ? isOpen(`2 ${n.id}`, j === 0) : null;
        const row = (x: AmountNode, depth: 1 | 2, o: boolean | null): Row => {
          const d = tr.at(x.node)!;
          return { key: `${d.level} ${d.id}`, id: d.id, name: d.name, depth, files: x.files, bytes: x.bytes, color: color(x), own: own(x), minor: false, open: o, parts: [], about: tell(d.name, x) };
        };
        out.push(row(g, 1, at));
        if (at) for (const k of g.kids) out.push(row(k, 2, null));
      });
    });
  return out;
});
/** `:class:` takes a group or a kind once the backend's words have it. */
const filters = (r: Row) => r.depth === 0 || !!vocab.value?.kinds?.some((k) => k.id === r.id);
const stack = computed(() => rows.value.filter((r) => r.depth === 0).flatMap((r) => r.parts.map((p) => ({ ...p, row: r }))).filter((p) => p.bytes > 0));

// columns as wide as their longest value (mono: 1ch a character), never narrower than the heading
const cols = computed(() => {
  const widest = (f: (c: Row) => string) => Math.max(5, ...rows.value.map((c) => f(c).length));
  return {
    "--cs-files": `${widest((c) => fmtInt(c.files))}ch`,
    "--cs-files-short": `${widest((c) => fmtCount(c.files))}ch`,
    "--cs-size": `${widest((c) => fmtSize(c.bytes))}ch`,
  };
});
const name = computed(() => props.s.node.name.split(/[\\/]/).filter(Boolean).pop() ?? props.s.node.name);

// the drive it is on when that isn't this computer's, and what is only online (it counts 0 here)
const places = computed(() => nodeMarks(props.s.place, { dir: props.s.node.kind === "dir", alloc: props.s.node.alloc }));

const tell = (what: string, c: { files: number; bytes: number }) =>
  t("{name}：{files} 个文件，{size}，占 {share}", { name: what, files: fmtInt(c.files), size: fmtSize(c.bytes), share: fmtShare(c.bytes, total.value) });
function describe(c: ClassStat): string {
  const about = tell(props.className(c.class_id), c);
  if (!c.parts.length) return about;
  // a folder class took files over (「游戏 · 其中视频 3 GB」)
  const parts = c.parts.slice(0, 5).map((p) => t("{name} {size}", { name: props.className(p.class_id), size: fmtSize(p.bytes) }));
  return t("{about}。其中按扩展名本是：{parts}", { about, parts: parts.join(byLang("、", ", ")) });
}

function toggle(): void {
  writeFlag(ALL_KEY, !all.value);
  all.value = !all.value;
}

/** Pointed out to a plugin (docs/plugins.md, section 5.5). */
function onMenu(which: string, e: MouseEvent): void {
  const s = get();
  const generation = s.views[props.viewId]?.info?.generation;
  if (generation == null || !takers(s, props.viewId).length) return;
  e.preventDefault();
  set({ quoteMenu: { quote: { viewId: props.viewId, generation, from: "class", which }, x: e.clientX, y: e.clientY } });
}
</script>

<template>
  <section :class="['cstat', { tree: inside.size > 0 }]" :style="cols">
    <header class="cstat-head">
      <h3 class="cstat-title" :title="s.path">{{ name }}</h3>
      <span class="cstat-total mono">{{ fmtSize(total) }}</span>
    </header>
    <slot name="switch" />
    <div class="cstat-sub">{{ t("按文件类别 · {n} 个文件", { n: fmtInt(files) }) }}</div>
    <PlaceMark v-for="m in places" :key="m.text" class="ins-place" :mark="m" />
    <ClassSlider v-if="tree && s.levels" />
    <div class="cstat-stack" role="img" :aria-label="s.classes.map(describe).join(' · ')">
      <span
        v-for="p in stack"
        :key="p.key"
        v-point="inPicture(p.row.id, p.row.color)"
        :class="hot && hot !== p.row.key ? 'dim' : undefined"
        :title="p.row.about"
        :style="{ flexGrow: p.bytes, background: p.color }"
        @mouseenter="hot = p.row.key"
        @mouseleave="hot = null"
      />
    </div>
    <div class="cstat-cols" aria-hidden="true">
      <span />
      <span>{{ t("类别") }}</span>
      <span class="cstat-files">{{ t("文件数") }}</span>
      <span class="cstat-size">{{ t("大小") }}</span>
      <span class="cstat-pct">{{ t("占比") }}</span>
    </div>
    <ul class="cstat-list">
      <li v-for="r in rows" :key="r.key" :class="['cstat-item', `d${r.depth}`]" :data-class="r.id" :data-level="r.depth + 1">
        <button v-if="r.open !== null" class="cstat-turn" :aria-expanded="r.open" :aria-label="r.open ? t('收起「{name}」', { name: r.name }) : t('展开「{name}」', { name: r.name })" @click="flip(r)">
          <Icon :name="r.open ? 'chevronDown' : 'chevronRight'" :size="12" />
        </button>
        <button
          v-point="filters(r) ? inPicture(r.id, r.color, r.name) : null"
          :class="['cstat-row', { hot: hot === r.key, minor: r.minor }]"
          :title="filters(r) ? t('{about}。点击按这一类过滤', { about: r.about }) : r.about"
          @click="filters(r) && filterByClass(viewId, r.depth === 0 ? r.name : r.id)"
          @contextmenu="onMenu(r.id, $event)"
          @mouseenter="hot = r.key"
          @mouseleave="hot = null"
          @focus="hot = r.key"
          @blur="hot = null"
        >
          <span :class="['swatch', { hollow: !r.own }]" :style="r.own ? { background: r.color } : { color: r.color }" />
          <span class="cstat-name">{{ r.name }}</span>
          <span class="cstat-files mono">
            <span class="full">{{ fmtInt(r.files) }}</span>
            <span class="short">{{ fmtCount(r.files) }}</span>
          </span>
          <span class="cstat-size mono">{{ fmtSize(r.bytes) }}</span>
          <span class="cstat-pct mono">{{ fmtShare(r.bytes, total) }}</span>
          <span v-if="r.depth === 0" class="cstat-bar">
            <span v-for="p in r.parts" :key="p.key" :style="{ width: `${total ? (p.bytes / total) * 100 : 0}%`, background: p.color }" />
          </span>
        </button>
      </li>
    </ul>
    <button v-if="folded.length > 0" class="cstat-more" :aria-pressed="all" @click="toggle">
      {{ all ? t("只显示主要类别") : t("显示全部类别（另有 {n} 个小众类别，共 {size}）", { n: folded.length, size: fmtSize(folded.reduce((a, c) => a + c.bytes, 0)) }) }}
    </button>
  </section>
</template>
