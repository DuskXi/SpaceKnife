<!-- Details panel (UI-MAIN-32…47, G11): details / class statistics / largest files of the selection
     (shell/Inspector.tsx). -->
<script setup lang="ts">
import { computed, ref, shallowRef, watch } from "vue";

import PluginIcon from "@/components/plugins/PluginIcon.vue";
import InspectorClassStats from "@/components/shell/InspectorClassStats.vue";
import InspectorContents from "@/components/shell/InspectorContents.vue";
import InspectorPurposes from "@/components/shell/InspectorPurposes.vue";
import InspectorTopRow from "@/components/shell/InspectorTopRow.vue";
import Icon from "@/components/ui/Icon.vue";
import Kbd from "@/components/ui/Kbd.vue";
import KnownPath from "@/components/ui/KnownPath.vue";
import KnownPlace from "@/components/ui/KnownPlace.vue";
import PlaceMark from "@/components/ui/PlaceMark.vue";
import { useFileKinds } from "@/composables/useFileKinds";
import { useLook } from "@/composables/useLook";
import { useThrottled } from "@/composables/useThrottled";
import { classHex, inkOn } from "@/lib/classes";
import { fmtAgo, fmtInt, fmtShare, fmtSize, sizeParts } from "@/lib/format";
import { inBrowser } from "@/lib/host";
import { t } from "@/lib/i18n";
import type { IconName } from "@/lib/icons";
import { offeredIn } from "@/lib/plugins";
import { NONE } from "@/lib/classTree";
import { litSpans, placeAtEnd, splitPath } from "@/lib/knownPath";
import { nodeMarks, skippedMark } from "@/lib/places";
import { handOff, handable, notOnDisk, notOpenable, revealLabel } from "@/lib/reveal";
import { isRunning } from "@/lib/scanProgress";
import { tagLabel } from "@/lib/tags";
import { palette } from "@/lib/theme";
import { summaryInterval } from "@/lib/throttle";
import { vPoint } from "@/lib/vPoint";
import type { SummaryGap, TreeSummaryResult } from "@/protocol/generated";
import { basketAdd, call, cancellable, newStartTab, viewCall } from "@/state/actions";
import { colorsOf } from "@/state/classLevel";
import { showsKnown } from "@/state/known";
import { chooseCommand } from "@/state/plugins";
import { get, patchStartForm, readText, set, toast, useApp, writeText } from "@/state/store";
import { Kind } from "@/visual/frame";

type Page = "details" | "classes" | "largest";
const PAGES: readonly Page[] = ["details", "classes", "largest"];
// red ▲, yellow ■, green ●, blue ◆: the names come from tagLabel (W7 「标签」 · 显示名)
const TAGS = [
  { color: "red", key: 1 },
  { color: "yellow", key: 2 },
  { color: "green", key: 3 },
  { color: "blue", key: 4 },
] as const;
const pageLabel = (p: Page) => ({ details: t("详情"), classes: t("类别"), largest: t("最大文件") })[p];

const props = defineProps<{ viewId: string }>();

const view = useApp((s) => s.views[props.viewId]);
const vocab = useApp((s) => s.vocab);
const settings = useApp((s) => s.settings); // tag display names (W7 标签)
const theme = useApp((s) => s.theme);
const pluginOffers = useApp((s) => s.pluginOffers);
const offers = computed(() => offeredIn(pluginOffers.value, "details"));
const page = ref<Page>("details");
const summary = shallowRef<TreeSummaryResult | null>(null);
// why the summary of a node could not be read: shown instead of 「正在读取…」 forever
const failure = shallowRef<{ node: number; message: string } | null>(null);
const retry = ref(0);
const frame = computed(() => view.value?.frame ?? null);
const scanId = computed(() => view.value?.state.scan_id);
const selRow = computed(() => frame.value?.info.selected_row ?? null);
const selKind = computed(() => (selRow.value != null && frame.value ? frame.value.kind[selRow.value]! : null));
// the selection, or the zoom root when nothing is selected (00 待定 6)
const node = computed(() => (selRow.value != null && frame.value && selKind.value! < Kind.SMALL ? frame.value.node[selRow.value]! : (view.value?.state.zoom_node ?? null)));
const synthetic = computed(() => (selRow.value != null && frame.value && selKind.value! >= Kind.SMALL ? selRow.value : null));
const seq = computed(() => frame.value?.info.seq ?? 0);
const running = useApp((s) => (scanId.value ? isRunning(s.scans[scanId.value]) : false));
// every frame may change the totals, but a summary walks the whole subtree: refresh it at most
// once a second while the scan runs (four frames a second), and the less often the larger the
// subtree (live monitoring of a busy disk changes something every few seconds); a request the
// next one replaces is dropped
const items = computed(() => (summary.value && summary.value.node.id === node.value ? summary.value.node.files + summary.value.node.dirs : 0));
const tick = useThrottled(seq, () => summaryInterval(items.value, running.value));

watch(
  [scanId, node, page, tick, retry] as const,
  ([scan, n, p], _old, onCleanup) => {
    if (!scan || n == null || n < 0) return;
    let alive = true;
    const job = cancellable("tree.summary", { scan_id: scan, node: n, top: p === "largest" ? 50 : 5 });
    job.promise
      .then((r) => {
        if (!alive || !r) return;
        summary.value = r;
        failure.value = null;
      })
      .catch((err: unknown) => {
        // the next refresh (or 「重试」) asks again
        if (alive) failure.value = { node: n, message: err instanceof Error ? err.message : String(err) };
      });
    onCleanup(() => {
      alive = false;
      job.cancel();
    });
  },
  { immediate: true },
);

// a failed refresh of the node shown keeps what was read; a node never read says why
const failed = computed(() => {
  const f = failure.value;
  const s = summary.value;
  return f && f.node === node.value && (!s || s.node.id !== node.value) ? f : null;
});
// parts of the summary the backend could not work out this time (tree.summary `gaps`); the rest
// shows as usual.
const gaps = computed<SummaryGap[]>(() => summary.value?.gaps ?? []);

const className = (id: string) => vocab.value?.classes.find((c) => c.id === id)?.name ?? id;
const hexOf = (id: string) => classHex(vocab.value, id);

async function revealSummary(s: TreeSummaryResult): Promise<void> {
  const scan = scanId.value;
  if (!scan) return;
  try {
    const path = handOff(await call("path.forms", { scan_id: scan, node: s.node.id }));
    if (path == null) toast(notOpenable());
    else window.sk.shell.showItemInFolder(path);
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  }
}

/** A start tab with this place typed in: the scan options stay the user's to check. */
function scanOther(path: string): void {
  newStartTab();
  patchStartForm(get().active, { path, picked: null, check: null });
}

const moreActions = () => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }));

const actions = computed(() => {
  const s = summary.value;
  if (!s) return [];
  // the keys act on the selection (state/shortcuts.ts): with nothing selected they do nothing, and
  // aren't promised; the buttons are for what the panel shows, the folder in the picture
  const key = (k: string) => (selRow.value == null ? undefined : k);
  const list: { icon: IconName; label: string; keys?: string; danger?: boolean; disabled?: boolean; run: () => void }[] = [];
  // the system is handed path.forms' text, which must name it (a name written escaped, not valid
  // Unicode, does not: told when asked)
  if (!inBrowser()) list.push({ icon: "reveal", label: revealLabel(), keys: key("Ctrl+E"), disabled: !s.on_disk || !handable(s.path), run: () => void revealSummary(s) });
  list.push({
    icon: "copy",
    label: t("复制路径"),
    keys: key("Ctrl+C"),
    run: () => {
      window.sk.shell.copyText(s.path);
      toast(t("已复制"));
    },
  });
  // the summary must be of the numbering the node was picked in (the frame's): a tree renumbered
  // in between names another item by that id, until the next frame and summary
  const sameNumbering = s.generation === frame.value?.info.generation;
  list.push({ icon: "basket", danger: true, label: t("加入删除篮"), keys: key("Delete"), disabled: !s.on_disk || !sameNumbering, run: () => void (scanId.value && basketAdd(scanId.value, s.node.id, s.generation)) });
  return list;
});

// ------------------------------------------------------------------ details

/** Files in the colours they have in the picture (state/classLevel.ts colorsOf): the selected one, the
 * largest ones of the page on the screen. */
const colors = useApp((s) => (void s.theme, colorsOf(props.viewId, s)));
const fileKind = useFileKinds(
  () => props.viewId,
  () => ({ scanId: scanId.value, generation: summary.value?.generation ?? 0, nodes: summary.value && summary.value.node.kind !== "dir" ? [summary.value.node.id] : [] }),
);
const topKinds = useFileKinds(
  () => props.viewId,
  () => ({ scanId: scanId.value, generation: summary.value?.generation ?? 0, nodes: page.value === "classes" ? [] : (summary.value?.top_files ?? []).slice(0, page.value === "details" ? 5 : undefined).map((f) => f.node.id) }),
);
const iconOf = (cls: string, kind: number) => {
  const hex = kind === NONE ? colors.value.top(cls) : colors.value.hex(kind);
  return { background: hex, color: inkOn(hex) };
};

const details = computed(() => {
  const s = summary.value;
  if (!s) return null;
  const n = s.node;
  const dir = n.kind === "dir";
  const [num, unit] = sizeParts(n.alloc);
  const vol = s.volume;
  const used = vol ? vol.total - vol.free : 0;
  const cls = !dir ? s.classes[0]?.class_id : undefined;
  let stats: string;
  if (dir) {
    const fields = { files: fmtInt(n.files), dirs: fmtInt(n.dirs), ago: fmtAgo(s.latest_mtime) };
    stats = t("{files} 个文件 · {dirs} 个文件夹 · 修改于 {ago}", fields);
  } else stats = t("{cls} · 修改于 {ago}", { cls: className(cls ?? "other"), ago: fmtAgo(n.mtime) });
  const shares: { label: string; part: number; whole: number }[] = [];
  if (s.parent) shares.push({ label: t("占 {name}", { name: s.parent.name.split(/[\\/]/).filter(Boolean).pop() ?? s.parent.name }), part: n.alloc, whole: s.parent.alloc });
  if (vol && used > 0) shares.push({ label: t("占 {volume} 已用", { volume: vol.mount_point.replace(/[\\/]+$/, "") }), part: n.alloc, whole: used });
  const fc = s.folder_class;
  const folderClass = fc
    ? {
        hex: hexOf(fc.class_id),
        text: fc.fallback ? t("其中没有类别的文件算作「{cls}」 · {reason}", { cls: className(fc.class_id), reason: fc.reason }) : t("整个文件夹算作「{cls}」 · {reason}", { cls: className(fc.class_id), reason: fc.reason }),
        title: t("由 {folder} 决定。右键菜单的「归类」可以更改", { folder: fc.folder }),
      }
    : null;
  return {
    n,
    dir,
    num,
    unit,
    icon: cls ? iconOf(cls, fileKind.value[0] ?? NONE) : undefined,
    stats,
    shares,
    folderClass,
    places: nodeMarks(s.place, { dir, alloc: n.alloc }),
  };
});

// ------------------------------------------------------------------ what it is, and what is in it

const knownOn = useApp((s) => showsKnown(s));
/** The path, and the places in it that are known (UI-VZ-37). */
const path = computed(() => {
  const s = summary.value;
  if (!s) return null;
  const marks = knownOn.value ? s.marks : null;
  return { parts: marks?.parts.length ? marks.parts : splitPath(s.path), spans: litSpans(marks), place: placeAtEnd(marks) };
});
// not while the scan runs: the folder changes all the time, and a drive takes half a second to look at
const look = useLook(() => {
  const s = summary.value;
  return s && page.value === "details" && s.node.kind === "dir" && !running.value && scanId.value ? { scanId: scanId.value, node: s.node.id, generation: s.generation, bytes: s.node.alloc, files: s.node.files } : null;
});
/** A rule has said what it is. */
const isKnown = computed(() => path.value?.place?.sure === "known");

/** 「按类型 / 按用途」 on the 「类别」 page; kept on this computer. */
const BY_KEY = "sk.classesBy";
const by = ref<"type" | "purpose">(readText(BY_KEY) === "purpose" ? "purpose" : "type");
function sortBy(v: "type" | "purpose"): void {
  by.value = v;
  writeText(BY_KEY, v);
}

const tags = computed(() => (void theme.value, TAGS).map((tg) => ({ ...tg, hex: palette().color.tag[tg.color], name: t("{tag}（Ctrl+{key}）", { tag: tagLabel(settings.value, tg.color), key: tg.key }) })));

// ------------------------------------------------------------------ a synthetic block

const syntheticView = computed(() => {
  const row = synthetic.value;
  const f = frame.value;
  if (row == null || !f) return null;
  const kind = f.kind[row]!;
  const count = f.count_[row]!;
  const [num, unit] = sizeParts(Number(f.size[row]));
  const text =
    kind === Kind.SMALL
      ? [t("{n} 个小项", { n: fmtInt(count) }), t("同一文件夹里单独画不下的小文件合并成一块。双击可以把它们逐个铺开。")]
      : kind === Kind.MORE
        ? [t("+{n} 项", { n: fmtInt(count) }), t("同级里画不下的条目合并成一块。双击可以把它们铺开。")]
        : kind === Kind.FREE
          ? [t("可用空间"), t("系统报告的卷可用空间。按 F 显示或隐藏。")]
          : [t("未知空间"), t("未知空间 = 系统报告的已用 − 已扫描合计，通常是无权限或系统保留的区域。以管理员身份扫描可以减少这部分（M4）。")];
  return { num, unit, title: text[0], text: text[1] };
});
</script>

<template>
  <aside class="inspector" :aria-label="t('详情面板')">
    <div class="inspector-head">
      <div class="segtabs" role="tablist" :aria-label="t('侧栏视图')">
        <button v-for="p in PAGES" :key="p" role="tab" :aria-selected="page === p" :class="page === p ? 'on' : ''" @click="page = p">
          {{ pageLabel(p) }}
        </button>
      </div>
      <div class="inspector-tools">
        <button class="icon-btn small" :aria-label="t('更多操作')" :title="t('更多操作（Shift+F10）')" @click="moreActions">
          <Icon name="more" />
        </button>
        <button class="icon-btn small" :aria-label="t('隐藏详情面板')" :title="t('隐藏详情面板')" @click="set({ inspectorHidden: true })">
          <Icon name="sidebar" />
        </button>
      </div>
    </div>
    <div class="inspector-body">
      <div v-if="synthetic == null && !failed && summary && gaps.length > 0" class="ins-gaps" role="note" :aria-label="t('部分信息没能读出')">
        <Icon name="warning" :size="14" />
        <ul>
          <li v-for="g in gaps" :key="g.part">{{ g.reason }}</li>
        </ul>
      </div>
      <template v-if="syntheticView">
        <div class="ins-name">
          <h2>{{ syntheticView.title }}</h2>
        </div>
        <div class="big-num">
          <span class="num">{{ syntheticView.num }}</span>
          <span class="unit">{{ syntheticView.unit }}</span>
        </div>
        <p class="muted">{{ syntheticView.text }}</p>
      </template>
      <div v-else-if="failed" class="ins-failed" role="alert">
        <div class="ins-failed-title">
          <Icon name="warning" :size="14" />
          {{ t("详情没能读出") }}
        </div>
        <div class="ins-failed-reason">{{ failed.message }}</div>
        <button class="ghost small" @click="retry++">{{ t("重试") }}</button>
      </div>
      <div v-else-if="!summary" class="muted">{{ t("正在读取…") }}</div>
      <template v-else-if="page === 'details' && details">
        <div class="ins-title">
          <div class="ins-icon" :style="details.icon">
            <Icon :name="details.dir ? 'folder' : 'file'" :size="18" />
          </div>
          <div class="ins-name">
            <h2>{{ details.n.name.split(/[\\/]/).filter(Boolean).pop() ?? details.n.name }}</h2>
            <KnownPath v-if="path" class="ins-path" :parts="path.parts" :spans="path.spans" names="others" tail />
          </div>
        </div>
        <KnownPlace v-if="path?.place" :place="path.place" />
        <div class="ins-size">
          <div class="big-num">
            <span class="num">{{ details.num }}</span>
            <span class="unit">{{ details.unit }}</span>
          </div>
          <div class="ins-stats" :title="t('精确 {alloc} 字节（逻辑 {size} 字节）', { alloc: fmtInt(details.n.alloc), size: fmtInt(details.n.size) })">
            {{ details.stats }}
          </div>
          <div v-if="details.folderClass" class="ins-fclass" :title="details.folderClass.title">
            <span class="swatch" :style="{ background: details.folderClass.hex }" />
            <span class="ins-fclass-text">{{ details.folderClass.text }}</span>
          </div>
          <PlaceMark v-for="m in details.places" :key="m.text" class="ins-place" :mark="m" />
        </div>
        <section class="ins-section">
          <h3>{{ t("占比") }}</h3>
          <div v-for="sh in details.shares" :key="sh.label" class="share">
            <div class="row-between small">
              <span class="muted">{{ sh.label }}</span>
              <span class="mono">
                <span class="strong">{{ fmtShare(sh.part, sh.whole) }}</span> <span class="muted">/ {{ fmtSize(sh.whole) }}</span>
              </span>
            </div>
            <div class="bar">
              <div :style="{ width: `${Math.min(100, sh.whole ? (sh.part / sh.whole) * 100 : 0)}%` }" />
            </div>
          </div>
        </section>
        <!-- apart from the program's own actions at the foot of the column: a plugin may call its
             button what it likes -->
        <InspectorContents v-if="look && look.look.parts.length" :look="look.look" :known="isKnown" :view-id="viewId" />
        <section v-if="offers.length" class="ins-section">
          <h3>{{ t("插件") }}</h3>
          <button v-for="{ plugin: p, place } in offers" :key="p.id" class="ghost small plugin-offer" @click="chooseCommand(p.id, place.command)">
            <PluginIcon :icon="p.icon" mark />
            <span class="plugin-says">
              <span class="cm-line">{{ place.title }}</span>
              <span class="cm-by">{{ t("插件 · {name}", { name: p.name }) }}</span>
            </span>
          </button>
        </section>
        <section v-if="details.dir && summary.top_files.length > 0" class="ins-section">
          <h3>{{ t("最大的子项") }}</h3>
          <div class="top-list">
            <InspectorTopRow
              v-for="(f, i) in summary.top_files.slice(0, 5)"
              :key="f.node.id"
              :node="f.node"
              :generation="summary.generation"
              :rel="f.rel_parent"
              :tag="f.tag ?? null"
              :cls="f.class_id"
              :kind="topKinds[i] ?? NONE"
              :whole="details.n.alloc"
              :view-id="viewId"
            />
          </div>
        </section>
        <!-- other drives and folders only online below it: seen, not scanned, not in its size -->
        <section v-if="summary.skipped.length > 0" class="ins-section">
          <div class="row-between">
            <h3>{{ t("没有进去扫描的地方") }}</h3>
            <span class="muted small mono">{{ summary.skipped.length }}</span>
          </div>
          <div class="top-list">
            <button v-for="k in summary.skipped" :key="k.node" v-point="{ view: viewId, name: k.path, nodes: [k.node], generation: summary.generation }" class="ins-skipped" :title="t('大小不算在上面。点一处，单独扫描它')" @click="scanOther(k.path)">
              <span class="mono">{{ k.path }}</span>
              <PlaceMark :mark="skippedMark(k.place)" />
            </button>
          </div>
        </section>
        <section class="ins-section">
          <div class="row-between">
            <h3>{{ t("标签") }}</h3>
            <span class="muted small">{{ t("Ctrl+1–4 · Ctrl+0 清除") }}</span>
          </div>
          <div class="tag-grid" role="group" :aria-label="t('颜色标签')">
            <button
              v-for="tg in tags"
              :key="tg.color"
              v-point="{ view: viewId, name: tg.name, tag: tg.color, color: tg.hex }"
              :aria-label="tg.name"
              :title="tg.name"
              :aria-pressed="summary.tag === tg.color"
              :class="['tag-btn', { on: summary.tag === tg.color }]"
              @click="viewCall(viewId, 'view.tag', { color: summary.tag === tg.color ? null : tg.color })"
            >
              <span :class="['tag-shape', tg.color]" />
              <span class="mono muted">{{ tg.key }}</span>
            </button>
          </div>
        </section>
      </template>
      <component :is="by === 'purpose' && scanId ? InspectorPurposes : InspectorClassStats" v-else-if="page === 'classes'" :s="summary" :view-id="viewId" :scan-id="scanId" :class-name="className">
        <template #switch>
          <div class="segmented small ins-by" role="radiogroup" :aria-label="t('怎么分')">
            <button v-for="v in ['type', 'purpose'] as const" :key="v" role="radio" :aria-checked="by === v" :class="{ on: by === v }" @click="sortBy(v)">{{ v === "type" ? t("按类型") : t("按用途") }}</button>
          </div>
        </template>
      </component>
      <section v-else class="ins-section">
        <h3>{{ t("最大的 {n} 个文件", { n: summary.top_files.length }) }}</h3>
        <div class="top-list">
          <InspectorTopRow
            v-for="(f, i) in summary.top_files"
            :key="f.node.id"
            :node="f.node"
            :generation="summary.generation"
            :rel="f.rel_parent"
            :tag="f.tag ?? null"
            :cls="f.class_id"
            :kind="topKinds[i] ?? NONE"
            :whole="summary.node.alloc"
            :view-id="viewId"
          />
        </div>
      </section>
    </div>
    <div v-if="summary && synthetic == null && !failed" class="inspector-actions">
      <button v-for="a in actions" :key="a.icon" class="action-row" :disabled="a.disabled" @click="a.run">
        <span :class="a.danger ? 'danger' : 'muted'">
          <Icon :name="a.icon" />
        </span>
        <span class="flex">{{ a.label }}</span>
        <Kbd v-if="a.keys">{{ a.keys }}</Kbd>
      </button>
      <div v-if="!summary.on_disk" class="muted small inspector-note">{{ notOnDisk() }}</div>
    </div>
  </aside>
</template>
