<!-- A path in which the parts that are one known place are bracketed by a light (UI-VZ-36, lib/knownPath.ts):
     in the breadcrumb (`crumbs`: a button per part) and small, in the details, the hover card and the
     results. A place that is only named like one has a grey dashed bracket and no light. The names are
     drawn, not text: a copied path is the path.

     `fit`: one line; what has no room gives way a step at a time until the rest fits. Otherwise it
     breaks after a separator, the bracket open at the end of the line and at the start of the next. -->
<script lang="ts">
import { computed, defineComponent, h, nextTick, onBeforeUnmount, onMounted, type PropType, ref, type VNode, watch } from "vue";

import Icon from "@/components/ui/Icon.vue";
import { t } from "@/lib/i18n";
import type { IconName } from "@/lib/icons";
import { CUTS, joint, type KnownSpan, type Piece, piecesOf } from "@/lib/knownPath";

/** Parts longer than this may break inside. */
const LONG = 28;

export default defineComponent({
  name: "KnownPath",
  props: {
    parts: { type: Array as PropType<readonly string[]>, required: true },
    spans: { type: Array as PropType<readonly KnownSpan[]>, default: () => [] },
    look: { type: String as PropType<"crumbs" | "text">, default: "text" },
    fit: Boolean,
    /** the least that is given up (KnownPath `cut` of piecesOf) */
    cut: { type: Number, default: 0 },
    /** names in the brackets: all; not of the last part's own place (it is named beside the path); none */
    names: { type: String as PropType<"all" | "others" | "none">, default: "all" },
    /** the last part is what the path is of: it stands out */
    tail: Boolean,
    /** `crumbs`: in front of the first part */
    icon: { type: String as PropType<IconName>, default: undefined },
    iconClass: { type: null as unknown as PropType<string | (string | undefined)[] | undefined>, default: undefined },
    lastLabel: { type: String, default: undefined },
  },
  emits: { pick: (_at: number) => true },
  setup(props, { emit, slots }) {
    const box = ref<HTMLElement | null>(null);
    const level = ref(props.cut);
    let busy = false;
    /** Step by step until it fits; what it takes is what is measured, so from the whole every time. */
    async function measure(): Promise<void> {
      if (!props.fit || busy) return;
      busy = true;
      for (let n = props.cut; n <= CUTS; n++) {
        level.value = n;
        await nextTick();
        const el = box.value;
        if (!el) break;
        if (n === props.cut) el.dataset.fitWidth = String(el.scrollWidth); // all of it, for the toolbar (lib/toolbarFit.ts)
        if (el.scrollWidth <= el.clientWidth + 1) break;
      }
      busy = false;
    }
    let ro: ResizeObserver | null = null;
    const crumbs = props.look === "crumbs";
    onMounted(() => {
      void measure();
      const around = box.value?.parentElement;
      if (!props.fit || !around || typeof ResizeObserver === "undefined") return;
      ro = new ResizeObserver(() => void measure());
      // in the toolbar the room it has depends on the other parts of it too
      for (const el of [around, ...(crumbs ? Array.from(around.children) : [])]) ro.observe(el);
    });
    onBeforeUnmount(() => ro?.disconnect());
    watch([() => props.parts, () => props.spans, () => props.cut], () => (props.fit ? void nextTick(measure) : (level.value = props.cut)));

    const last = computed(() => props.parts.length - 1);
    const slash = computed(() => (props.parts[0] === "/" ? "/" : "\\"));
    // 「C:」 in front of a separator, 「C:\\」 alone
    const text = (at: number) => (props.parts.length === 1 && !crumbs ? "" : props.parts[at]!.replace(/[\\/]+$/, "")) || props.parts[at]!;

    const sep = (before: Piece): VNode[] => {
      if (crumbs) return [h("span", { class: "crumb-arrow" }, h(Icon, { name: "chevronRight", size: 12 }))];
      const s = before.kind === "part" ? joint(props.parts, before.at) : slash.value;
      return s ? [h("span", { class: "kp-sep" }, s), ...(props.fit ? [] : [h("wbr")])] : [];
    };
    const part = (at: number): VNode => {
      const here = at === last.value;
      if (!crumbs) return h("span", { class: ["kp-part", { here: here && props.tail, long: text(at).length > LONG }] }, text(at));
      return h("button", { class: here ? "crumb-cur" : "crumb", "aria-label": here ? props.lastLabel : undefined, onClick: () => emit("pick", at) }, [at === 0 && props.icon ? h(Icon, { name: props.icon, class: props.iconClass }) : null, h("span", { class: "kp-text" }, text(at))]);
    };
    const draw = (list: readonly Piece[]): VNode[] =>
      list.flatMap((p, i) => {
        const before = i > 0 ? sep(list[i - 1]!) : [];
        if (p.kind === "part") return [...before, part(p.at)];
        if (p.kind === "dots") return [...before, h("span", { class: "kp-dots", title: props.parts.slice(p.from, p.to + 1).map((_, k) => text(p.from + k)).join(slash.value) }, "…")];
        const { place, to } = p.span;
        const like = place.sure === "name_only";
        const name = like ? t("像是 {name}", { name: place.name }) : place.name;
        const named = p.plate || props.names === "all" || (props.names === "others" && to !== last.value);
        return [
          ...before,
          h("span", { class: ["kp", { like, plate: p.plate }], title: [name, ...place.why].join("\n") }, [
            ...(p.plate ? [] : draw(p.kids)),
            named ? h("span", { class: "kp-name", "data-name": name, "aria-label": name, role: "note" }) : null,
            ...(p.plate && p.kids.length ? [...sep(p.kids[0]!), ...draw(p.kids)] : []),
          ]),
        ];
      });
    return () => h(crumbs ? "nav" : "span", { ref: box, class: crumbs ? ["crumbs", "kp-crumbs", { tight: level.value >= CUTS }] : ["kp-path", "mono", { one: props.fit }] }, [...draw(piecesOf(props.parts.length, props.spans, level.value)), slots.default?.()]);
  },
});
</script>
