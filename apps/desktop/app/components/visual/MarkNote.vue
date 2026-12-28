<!-- What a plugin says of the blocks it marked, beside them (docs/plugins.md, section 5.2): its name
     first, then its words as plain text, and with several marks which number is what. Part of the
     picture: under the hover card, the filter's floater and everything that asks the user something;
     it takes no click. Without room beside the marks the line above the picture says it. -->
<script lang="ts">
import type { MarkSet } from "@/visual/marks";
import type { Pt } from "@/visual/types";
import type { Pointed } from "@/state/store";

export interface NoteAbout {
  said: Pointed;
  set: MarkSet;
  /** the picture, device px */
  w: number;
  h: number;
  /** whether something is drawn at a point of it; undefined: everywhere */
  drawn?: (p: Pt) => boolean;
}
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";

import Icon from "@/components/ui/Icon.vue";
import { fmtSize } from "@/lib/format";
import { t } from "@/lib/i18n";
import { call } from "@/state/actions";
import { get, patchView, useApp } from "@/state/store";
import { scaled } from "@/visual/hit";
import { type NotePlace, placeNote } from "@/visual/marks";

const props = defineProps<{ about: NoteAbout; viewId: string }>();

/** So many are named; the rest are counted. */
const NAMED = 6;

const layer = ref<HTMLElement | null>(null);
const card = ref<HTMLElement | null>(null);
const place = shallowRef<NotePlace | null>(null);
const plugin = useApp((s) => s.plugin);
const icon = computed(() => (plugin.value?.id === props.about.said.by.id ? plugin.value.icon : ""));
/** the side of the picture the plugin's page is at */
const panel = computed(() => (plugin.value && !plugin.value.hidden && plugin.value.at !== "tab" ? plugin.value.at : null));

// ------------------------------------------------------------------ which number is what
// the program's own names of them, not what the plugin wrote; a single block has its name on it,
// unless it is too small for one

const list = computed(() => {
  const { set } = props.about;
  return set.marks.some((m) => m.badge || m.ring) ? set.marks.slice(0, NAMED) : [];
});
const names = shallowRef<Record<number, { name: string; size: string }>>({});
const nodes = computed(() => (list.value.length ? props.about.said.nodes.slice(0, 20) : []));
watch(
  [() => nodes.value.join(), () => props.about.said.generation],
  async () => {
    const scan_id = get().views[props.viewId]?.state.scan_id;
    if (!scan_id || !nodes.value.length) return;
    const found = await Promise.all(nodes.value.map((node) => call("tree.node", { scan_id, node }).catch(() => null)));
    names.value = Object.fromEntries(found.flatMap((r) => (r ? [[r.node.id, { name: r.node.name || r.path, size: fmtSize(r.node.alloc) }]] : [])));
  },
  { immediate: true },
);
const legend = computed(() => list.value.map((m) => ({ no: m.no, badge: !!m.badge, ...names.value[props.about.said.nodes[m.no - 1]!] })));
const rest = computed(() => props.about.set.marks.length - list.value.length);

// ------------------------------------------------------------------ where it stands

function put(): void {
  const [e, c] = [layer.value, card.value];
  const { set, w, h, said } = props.about;
  if (!e || !c || !e.clientWidth || (list.value.length && !Object.keys(names.value).length)) return;
  const k = e.clientWidth / w;
  const at = e.getBoundingClientRect();
  const floats = [...document.querySelectorAll(".floater, .inspector-open")].map((x) => x.getBoundingClientRect()).filter((r) => r.width > 0);
  place.value = placeNote({
    w: e.clientWidth,
    h: h * k,
    note: { w: c.offsetWidth, h: c.offsetHeight },
    marks: set.marks.map((m) => ({
      box: scaled(m.box, k),
      rim: m.rim.map((line) => line.map((p) => ({ x: p.x * k, y: p.y * k }))),
      ring: m.ring && { x: m.ring.x * k, y: m.ring.y * k, r: m.ring.r * k },
    })),
    keep: [
      ...set.marks.flatMap(({ badge: b }) => (b ? [scaled({ x: b.x - b.w / 2, y: b.y - b.h / 2, w: b.w, h: b.h }, k)] : [])),
      ...floats.map((r) => ({ x: r.left - at.left, y: r.top - at.top, w: r.width, h: r.height })),
    ],
    panel: panel.value,
    drawn: props.about.drawn && ((p) => props.about.drawn!({ x: p.x / k, y: p.y / k })),
    last: place.value,
  });
  const v = get().views[props.viewId];
  if (v?.marks === said && v.noted !== !!place.value) patchView(props.viewId, { noted: !!place.value });
}
watch(() => props.about.said, () => (place.value = null));
watch([() => props.about, names, panel], put, { flush: "post" });
let sizes: ResizeObserver | null = null;
onMounted(() => {
  put();
  if (typeof ResizeObserver === "undefined") return;
  sizes = new ResizeObserver(put); // the window, the fonts
  for (const e of [layer.value, card.value]) if (e) sizes.observe(e);
});
onBeforeUnmount(() => sizes?.disconnect());

/** The host fades it with the marks: they come and go as one. */
const fade = (level: number): void => void (layer.value && (layer.value.style.opacity = String(level)));
defineExpose({ fade });
</script>

<template>
  <div ref="layer" class="mark-layer" :class="{ off: !place }">
    <svg v-if="place?.line" aria-hidden="true">
      <template v-for="under in [true, false]" :key="String(under)">
        <line :class="{ under }" :x1="place.line[0].x" :y1="place.line[0].y" :x2="place.line[1].x" :y2="place.line[1].y" />
        <circle :class="{ under }" :cx="place.line[1].x" :cy="place.line[1].y" :r="under ? 4.5 : 3" />
      </template>
    </svg>
    <div ref="card" class="mark-note" role="status" :style="{ left: `${place?.x ?? 0}px`, top: `${place?.y ?? 0}px` }">
      <div class="mark-by">
        <img v-if="icon" :src="icon" alt="" />
        <Icon v-else name="plugin" :size="14" />
        <span>{{ t("插件「{name}」说", { name: about.said.by.name }) }}</span>
      </div>
      <p>{{ about.said.note }}</p>
      <ul v-if="legend.length">
        <li v-for="m in legend" :key="m.no">
          <b v-if="m.badge">{{ m.no }}</b>
          <bdi>{{ m.name }}</bdi>
          <span class="mono">{{ m.size }}</span>
        </li>
        <li v-if="rest > 0" class="muted">{{ t("还有 {n} 处", { n: rest }) }}</li>
      </ul>
    </div>
  </div>
</template>
