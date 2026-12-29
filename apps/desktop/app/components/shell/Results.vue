<!-- W3 「匹配结果」 sidebar (UI-W3-27…34, UI-W3-38; shell/Results.tsx): summary, the expression as
     condition capsules, the result list (rows grouped by visible block, served page by page by
     view.results), key hints. -->
<script setup lang="ts">
import { computed, nextTick, onMounted, onScopeDispose, ref, shallowRef, watch } from "vue";

import Icon from "@/components/ui/Icon.vue";
import Kbd from "@/components/ui/Kbd.vue";
import KnownPath from "@/components/ui/KnownPath.vue";
import { useFileKinds } from "@/composables/useFileKinds";
import { usePathMarks } from "@/composables/usePathMarks";
import { useThrottled } from "@/composables/useThrottled";
import { inkOn } from "@/lib/classes";
import { NONE } from "@/lib/classTree";
import { fmtInt, fmtShare, fmtSize, sizeParts } from "@/lib/format";
import { splitPlaceholders } from "@/lib/hoverCard";
import { t } from "@/lib/i18n";
import { type KnownSpan, litSpans } from "@/lib/knownPath";
import {
  type Capsule,
  capsules,
  chipCapsules,
  describeRow,
  extClasses,
  type ListRange,
  PAGE,
  pagesFor,
  pagesReady,
  pendingLabel,
  rangeAt,
  renderedRows,
  ROW_H,
  rowAt as pagedRow,
  rowCount,
  scrollToRow,
  type Sort,
  SORTS,
  sortLabel,
} from "@/lib/results";
import { isRunning } from "@/lib/scanProgress";
import { type Point, usePoint, vPoint } from "@/lib/vPoint";
import type { ResultRow, ViewResults } from "@/protocol/generated";
import { colorsOf } from "@/state/classLevel";
import { basketAdd, cancellable, clearFilter, viewCall } from "@/state/actions";
import { get, patchView, set, useApp } from "@/state/store";
import { addLongList, fits } from "@/state/under";

const props = defineProps<{ viewId: string }>();
const point = usePoint();

const filter = useApp((s) => s.views[props.viewId]?.filter ?? null);
const parse = useApp((s) => s.views[props.viewId]?.parse ?? null);
const scanned = useApp((s) => s.views[props.viewId]?.info?.scanned ?? 0);
const seq = useApp((s) => s.views[props.viewId]?.info?.seq ?? 0);
const rootLabel = useApp((s) => s.views[props.viewId]?.info?.breadcrumb[0]?.label ?? "");
const scanId = useApp((s) => s.views[props.viewId]?.state.scan_id ?? "");
const storedSort = useApp((s) => (s.views[props.viewId]?.state.results_sort ?? "size") as Sort);
const vocab = useApp((s) => s.vocab);
const sort = ref<Sort>(storedSort.value);
const range = ref<ListRange>({ first: 0, count: 20 });
const shown = shallowRef<{ meta: ViewResults; pages: Map<number, ResultRow[]> } | null>(null);
const active = ref(-1);
const list = ref<HTMLDivElement | null>(null);
let cache = { key: "", pages: new Map<number, ResultRow[]>(), inflight: new Map<number, () => void>() };
// the numbering each row's node id and key were read in (view.results `generation`)
const rowGeneration = new WeakMap<ResultRow, number>();
// a new frame invalidates every page; while the scan runs (four frames a second) refetch once a second
const running = useApp((s) => isRunning(s.scans[scanId.value]));
const tick = useThrottled(seq, () => (running.value ? 1000 : 0));
const extClass = computed(() => extClasses(vocab.value?.classes));

watch([() => props.viewId, storedSort], ([, s]) => (sort.value = s));
watch(() => props.viewId, () => point.away());
// pages still on their way when the panel goes are not needed any more
onScopeDispose(() => cache.inflight.forEach((cancel) => cancel()));

// fetch the pages under the visible range; keep showing the previous rows until they arrive
watch(
  [() => props.viewId, tick, sort, () => range.value.first, () => range.value.count, () => filter.value?.active] as const,
  ([viewId, n, order, , , on]) => {
    if (!on) return;
    const key = `${viewId}:${n}:${order}`;
    if (cache.key !== key) {
      cache.inflight.forEach((cancel) => cancel()); // pages of an older frame or order
      cache = { key, pages: new Map(), inflight: new Map() };
    }
    const c = cache;
    const need = pagesFor(range.value);
    const publish = (meta: ViewResults) => {
      if (pagesReady(need, c.pages, meta.total)) shown.value = { meta, pages: new Map(c.pages) };
    };
    for (const p of need) {
      if (c.pages.has(p) || c.inflight.has(p)) continue;
      const job = cancellable("view.results", { view_id: viewId, sort: order, offset: p * PAGE, limit: PAGE });
      c.inflight.set(p, job.cancel);
      job.promise
        .then((res) => {
          if (cache.key !== key) return;
          c.inflight.delete(p);
          if (!res) return;
          // pages of one list may come from different frames: each row keeps its numbering
          for (const r of res.rows) rowGeneration.set(r, res.generation);
          c.pages.set(p, res.rows);
          publish(res);
        })
        .catch(() => c.inflight.delete(p));
    }
  },
  { immediate: true },
);

function onScroll(): void {
  const el = list.value;
  if (!el) return;
  const r = rangeAt(el.scrollTop, el.clientHeight);
  if (r.first !== range.value.first || r.count !== range.value.count) range.value = r;
}
let ro: ResizeObserver | null = null;
onMounted(() => {
  if (!list.value || typeof ResizeObserver === "undefined") return;
  ro = new ResizeObserver(onScroll);
  ro.observe(list.value);
});
onScopeDispose(() => ro?.disconnect());

const meta = computed(() => shown.value?.meta ?? null);
const total = computed(() => meta.value?.total ?? 0);
const rowAt = (i: number): ResultRow | undefined => pagedRow(shown.value?.pages, i);

function changeSort(s: Sort): void {
  sort.value = s;
  const v = get().views[props.viewId];
  if (v) patchView(props.viewId, { state: { ...v.state, results_sort: s } });
  active.value = -1;
  list.value?.scrollTo({ top: 0 });
}

/** The block a row stands for (UI-VZ-38), in the colour of its icon; a merged one is known by its key. */
function inPicture(r: ResultRow | undefined, cls: string | null, name?: string): Point {
  if (!r || r.kind === "rest") return null;
  const color = cls ? iconHex(cls, r.key) : undefined;
  const generation = rowGeneration.get(r);
  return { view: props.viewId, name, generation, color, ...(r.kind === "group" ? { keys: [r.key] } : { nodes: [r.node] }) };
}
const locate = (r: ResultRow) => r.kind !== "rest" && void viewCall(props.viewId, "view.reveal", { key: r.key });
// the unified context menu for a result: its block is located first, so the menu has it (UI-W5-01)
async function menuFor(r: ResultRow, x: number, y: number): Promise<void> {
  if (r.kind === "rest") return;
  await viewCall(props.viewId, "view.reveal", { key: r.key });
  set({ menu: { viewId: props.viewId, scanId: scanId.value, key: r.key, node: r.kind === "group" ? null : r.node, x, y, generation: rowGeneration.get(r) ?? null } });
}
const zoom = (r: ResultRow) => r.kind !== "rest" && void viewCall(props.viewId, "view.zoom", { key: r.key });
const toBasket = (r: ResultRow) => {
  if (r.kind === "file" || r.kind === "folder") void basketAdd(scanId.value, r.node, rowGeneration.get(r));
};

function moveTo(i: number): void {
  const k = Math.max(0, Math.min(total.value - 1, i));
  active.value = k;
  const el = list.value;
  if (el) {
    const top = scrollToRow(k, el.scrollTop, el.clientHeight);
    if (top !== null) el.scrollTop = top;
  }
  const r = rowAt(k);
  if (r) point.at(inPicture(r, describeRow(r, rootLabel.value, extClass.value).cls));
}

function onKey(e: KeyboardEvent): void {
  if (e.altKey || e.ctrlKey || e.metaKey) return; // Alt+↑, Ctrl+Home… are view shortcuts
  const a = active.value;
  const r = a >= 0 ? rowAt(a) : undefined;
  let handled = true;
  if (e.key === "ArrowDown") moveTo(a + 1);
  else if (e.key === "ArrowUp") moveTo(a - 1);
  else if (e.key === "Home") moveTo(0);
  else if (e.key === "End") moveTo(total.value - 1);
  else if (e.key === "PageDown") moveTo(a + Math.max(1, range.value.count - 1));
  else if (e.key === "PageUp") moveTo(a - Math.max(1, range.value.count - 1));
  else if (e.key === "Enter" && r) zoom(r);
  else if (e.key === "Delete" && r) toBasket(r);
  else if (e.key === " " && r) locate(r);
  else handled = false;
  if (handled) {
    e.preventDefault();
    e.stopPropagation();
  }
}

const files = computed(() => filter.value?.files ?? 0);
const folders = computed(() => filter.value?.folders ?? 0);
const alloc = computed(() => filter.value?.alloc ?? 0);
const big = computed(() => sizeParts(alloc.value));
const share = computed(() => splitPlaceholders(t("占已扫描 {size} 的 {share}")));

/** The rendered rows: index, row (undefined while its page is on its way) and what it says. */
const rows = computed(() => {
  const [first, last] = renderedRows(range.value, total.value);
  const out: { i: number; r: ResultRow | undefined; d: ReturnType<typeof describeRow> | null }[] = [];
  for (let i = first; i < last; i++) {
    const r = rowAt(i);
    out.push({ i, r, d: r ? describeRow(r, rootLabel.value, extClass.value) : null });
  }
  return out;
});
// the known places in the paths on the screen (UI-VZ-37); a scan that is running renumbers all the time
const generation = useApp((s) => s.views[props.viewId]?.info?.generation ?? 0);
const paths = computed(() => rows.value.flatMap(({ r }) => (r && (r.kind === "file" || r.kind === "folder") && rowGeneration.get(r) === generation.value ? [r] : [])));
const marks = usePathMarks(() => ({ scanId: running.value ? undefined : scanId.value, generation: generation.value, nodes: paths.value.map((r) => r.node) }));
/** By row key: the folder the row is in, as parts, and the places in it. */
const marksOf = computed(() => {
  const out = new Map<number, { parts: string[]; spans: KnownSpan[] }>();
  paths.value.forEach((r, i) => {
    const m = marks.value[i];
    const last = (m?.parts.length ?? 0) - 2; // the row's own name stands above
    if (!m || last < 0) return;
    const spans = litSpans(m).filter((s) => s.from <= last).map((s) => ({ ...s, to: Math.min(s.to, last) }));
    if (spans.length) out.set(r.key, { parts: m.parts.slice(0, last + 1), spans });
  });
  return out;
});
const spansOf = (r: ResultRow) => marksOf.value.get(r.key)?.spans ?? [];

// a file's icon in the colour it has in the picture (its class's until that is known)
const colors = useApp((s) => (void s.theme, colorsOf(props.viewId, s)));
const drawnFiles = computed(() => paths.value.filter((r) => r.kind === "file"));
const kinds = useFileKinds(
  () => props.viewId,
  () => ({ scanId: running.value ? undefined : scanId.value, generation: generation.value, nodes: drawnFiles.value.map((r) => r.node) }),
);
const kindOf = computed(() => new Map(drawnFiles.value.map((r, i) => [r.key, kinds.value[i]!])));
function iconHex(cls: string, key: number): string {
  const kind = kindOf.value.get(key) ?? NONE;
  return kind === NONE ? colors.value.top(cls) : colors.value.hex(kind);
}
const iconStyle = (cls: string | null, key: number) => {
  if (!cls) return undefined;
  const hex = iconHex(cls, key);
  return { background: hex, color: inkOn(hex) };
};

// the row for the block under the pointer can be one without an element: only the ones near the visible
// ones have it. Of the pages that were read the place is known.
onScopeDispose(
  addLongList((u) => {
    const el = list.value;
    if (!el || u.view !== props.viewId) return null;
    const [first, last] = renderedRows(range.value, total.value);
    let best: { i: number; r: ResultRow; score: number } | null = null;
    for (const [p, rows] of shown.value?.pages ?? [])
      rows.forEach((r, k) => {
        const p0 = inPicture(r, null);
        const score = p0 ? fits(p0, u) : 0;
        if (score > (best?.score ?? 0)) best = { i: p * PAGE + k, r, score };
      });
    const b = best as { i: number; r: ResultRow } | null;
    if (!b || (b.i >= first && b.i < last)) return null; // (its element knows)
    const d = describeRow(b.r, rootLabel.value, extClass.value);
    return { box: el.getBoundingClientRect(), up: b.i < first, name: d.name, color: d.cls ? iconHex(d.cls, b.r.key) : undefined };
  }),
);

function onRowClick(i: number, r: ResultRow | undefined): void {
  active.value = i;
  list.value?.focus({ preventScroll: true });
  if (r) locate(r);
}
function onRowMenu(i: number, r: ResultRow | undefined, e: MouseEvent): void {
  active.value = i;
  if (r) void menuFor(r, e.clientX, e.clientY);
}

// ------------------------------------------------------------------ sort menu

const sortOpen = ref(false);
const sortBox = ref<HTMLDivElement | null>(null);
const closeSort = (e: MouseEvent) => {
  if (!sortBox.value?.contains(e.target as Node)) sortOpen.value = false;
};
watch(sortOpen, async (open) => {
  if (!open) return window.removeEventListener("mousedown", closeSort);
  window.addEventListener("mousedown", closeSort);
  await nextTick();
  sortBox.value?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus(); // autoFocus
});
onScopeDispose(() => window.removeEventListener("mousedown", closeSort));
function pickSort(s: Sort): void {
  sortOpen.value = false;
  if (s !== sort.value) changeSort(s);
}
function onSortKey(e: KeyboardEvent): void {
  if (e.key === "Escape") {
    e.stopPropagation();
    sortOpen.value = false;
  }
}

// ------------------------------------------------------------------ conditions (UI-W3-30)

// the conditions of the last expression without errors: that is what the picture still shows
let lastValid: ((className: (id: string) => string) => Capsule[]) | null = null;
const conditions = computed(() => {
  const p = parse.value;
  const normal = p?.normal;
  if (normal) lastValid = (name) => capsules(normal, name);
  else if (p?.syntax === "everything" && !p.diagnostics.some((d) => d.severity === "error")) lastValid = (name) => chipCapsules(p.chips, name);
  if (!lastValid) return null;
  const v = vocab.value;
  const caps = lastValid((id) => v?.classes.find((c) => c.id === id)?.name ?? id);
  const pending = p?.pending?.category ?? null;
  if (!caps.length && !pending) return null;
  return { caps, pending };
});
</script>

<template>
  <aside class="inspector results" :aria-label="t('匹配结果')">
    <div class="res-head">
      <h2>{{ t("匹配结果") }}</h2>
      <span class="flex" />
      <button class="ghost small res-exit" :title="t('清除过滤，回到详情（Esc）')" @click="clearFilter(viewId)">
        <Icon name="close" :size="12" />
        {{ t("清除过滤") }}
      </button>
      <div ref="sortBox" class="res-sort">
        <button class="ghost small" aria-haspopup="menu" :aria-expanded="sortOpen" :aria-label="t('排序：{sort}', { sort: sortLabel(sort) })" @click="sortOpen = !sortOpen">
          {{ sortLabel(sort) }}
          <Icon name="chevronDown" :size="12" />
        </button>
        <div v-if="sortOpen" class="menu" role="menu" :aria-label="t('排序方式')" @keydown="onSortKey">
          <button v-for="s in SORTS" :key="s" role="menuitemradio" :aria-checked="s === sort" class="menu-item" @click="pickSort(s)">
            <span class="menu-check"><Icon v-if="s === sort" name="check" :size="14" /></span>
            {{ sortLabel(s) }}
          </button>
        </div>
      </div>
      <button class="icon-btn small" :aria-label="t('隐藏侧栏')" :title="t('隐藏侧栏')" @click="set({ inspectorHidden: true })">
        <Icon name="sidebar" />
      </button>
    </div>
    <div class="res-top">
      <div class="res-summary">
        <div class="big-num">
          <span class="num">{{ big[0] }}</span>
          <span class="unit">{{ big[1] }}</span>
          <span class="res-count mono">{{ folders ? t("{d} 个文件夹 · {n} 项", { d: fmtInt(folders), n: fmtInt(files) }) : t("{n} 项", { n: fmtInt(files) }) }}</span>
        </div>
        <div class="bar" role="img" :aria-label="t('占已扫描的 {share}', { share: fmtShare(alloc, scanned) })">
          <div :style="{ width: `${Math.min(100, scanned ? (alloc / scanned) * 100 : 0)}%` }" />
        </div>
        <div class="small muted"
          ><template v-for="(part, k) in share" :key="k"
            ><template v-if="!part.slot">{{ part.text }}</template
            ><span v-else-if="part.text === 'size'" class="mono strong">{{ fmtSize(scanned) }}</span
            ><span v-else-if="part.text === 'share'" class="mono strong">{{ fmtShare(alloc, scanned) }}</span></template
          ></div
        >
      </div>
      <section v-if="conditions" class="res-conds" :aria-label="t('条件')">
        <h3>{{ t("条件") }}</h3>
        <div class="conds">
          <span v-for="(c, ci) in conditions.caps" :key="ci" class="cond">
            <span class="cond-label">{{ c.label }}</span>
            <span v-for="(v, k) in c.values" :key="k"
              ><span v-if="k > 0" class="cond-join">{{ c.joiner }}</span><code :class="v.cls">{{ v.text }}</code></span
            >
          </span>
          <span v-if="conditions.pending" class="cond pending">
            <span class="cond-label">{{ pendingLabel(conditions.pending) }}</span>
            <span class="muted">{{ t("选择中…") }}</span>
          </span>
        </div>
      </section>
    </div>
    <div class="res-cols" aria-hidden="true">
      <span>{{ t("名称") }}</span>
      <span>{{ t("大小") }}</span>
    </div>
    <div
      ref="list"
      class="res-list"
      role="listbox"
      :aria-label="t('匹配结果列表')"
      tabindex="0"
      :aria-activedescendant="active >= 0 ? `${viewId}-res-${active}` : undefined"
      @scroll="onScroll"
      @keydown="onKey"
      @blur="point.away()"
    >
      <div :style="{ height: `${total * ROW_H}px` }" class="res-spacer">
        <template v-for="{ i, r, d } in rows" :key="i">
          <div v-if="!r || !d" class="res-row loading" :style="{ top: `${i * ROW_H}px` }" aria-hidden="true" />
          <div
            v-else
            :id="`${viewId}-res-${i}`"
            v-point="inPicture(r, d.cls, d.name)"
            :class="['res-row', { on: i === active, rest: r.kind === 'rest' }]"
            :style="{ top: `${i * ROW_H}px` }"
            role="option"
            :aria-selected="i === active"
            :aria-label="d.spoken"
            @click="onRowClick(i, r)"
            @dblclick="zoom(r)"
            @contextmenu.prevent="onRowMenu(i, r, $event)"
          >
            <span :class="['res-icon', r.kind]" :style="iconStyle(d.cls, r.key)">
              <Icon :name="r.kind === 'file' ? 'file' : r.kind === 'folder' ? 'folder' : 'layers'" :size="15" />
            </span>
            <span class="res-text">
              <span class="res-name">
                <span class="res-label" :title="d.name">{{ d.name }}</span>
                <span v-if="r.tag" :class="['tag-mini', r.tag, { inherited: r.tag_inherited }]" role="img" :aria-label="d.tag" :title="d.tag" />
                <span v-if="r.kind === 'folder'" class="res-n mono">{{ rowCount(r) }}</span>
                <span v-if="r.kind === 'group' && r.name && r.count > 1" class="res-n mono">{{ t("{n} 项", { n: fmtInt(r.count) }) }}</span>
              </span>
              <span class="res-path mono" :title="d.path">
                <KnownPath v-if="spansOf(r).length" :parts="marksOf.get(r.key)!.parts" :spans="spansOf(r)" fit names="none" />
                <span v-else><bdi dir="ltr">{{ d.path }}</bdi></span>
              </span>
            </span>
            <span class="res-size">
              <span class="mono">{{ fmtSize(r.alloc) }}</span>
              <span class="res-bar">
                <span :style="{ width: `${meta?.max_alloc ? Math.max(2, (r.alloc / meta.max_alloc) * 100) : 0}%` }" />
              </span>
            </span>
          </div>
        </template>
      </div>
      <div v-if="meta && total === 0" class="res-empty">
        <Icon name="search" :size="20" />
        <div>{{ t("当前位置下没有匹配项") }}</div>
        <div class="small muted">{{ t("放宽条件，或回到上一级（Alt+↑）在更大的范围里找") }}</div>
      </div>
    </div>
    <div class="res-hints small muted">
      <span>{{ t("单击定位") }}</span>
      <span><Kbd>Enter</Kbd> {{ t("放大进入") }}</span>
      <span><Kbd>Delete</Kbd> {{ t("加入删除篮") }}</span>
    </div>
  </aside>
</template>
