<!-- 「按用途」 on the 「类别」 page (UI-MAIN-72, docs/composition.md section 4): the folder's space by what
     it is for, every file in one group. A row opens to the largest places in it; a click on one finds
     it in the picture. -->
<script setup lang="ts">
import { computed, onScopeDispose, reactive, ref, shallowRef, watch } from "vue";

import Icon from "@/components/ui/Icon.vue";
import KnownPath from "@/components/ui/KnownPath.vue";
import { usePathMarks } from "@/composables/usePathMarks";
import { fmtInt, fmtShare, fmtSize } from "@/lib/format";
import { t } from "@/lib/i18n";
import { placeAtEnd, splitPath } from "@/lib/knownPath";
import { purposeColors } from "@/lib/look";
import { vPoint } from "@/lib/vPoint";
import type { PurposePlace, TreePurposesResult, TreeSummaryResult } from "@/protocol/generated";
import { cancellable } from "@/state/actions";
import { colorsOf } from "@/state/classLevel";
import { reveal } from "@/state/reveal";
import { useApp } from "@/state/store";

defineOptions({ inheritAttrs: false });
const props = defineProps<{ s: TreeSummaryResult; viewId: string; scanId: string }>();
/** Places named in a group; the groups open by themselves; the ones listed before 「其余 N 类」. */
const PLACES = 6;
const OPEN = 2;
const MOST = 8;

const result = shallowRef<TreePurposesResult | null>(null);
const failed = ref("");
const all = ref(false);
const colors = useApp((s) => (void s.theme, colorsOf(props.viewId, s)));
const classTree = useApp((s) => s.classTree?.version);
let job: { cancel(): void } | null = null;
watch(
  () => [props.scanId, props.s.node.id, props.s.generation, props.s.node.alloc, classTree.value] as const,
  ([scan_id, node], old) => {
    job?.cancel();
    failed.value = "";
    if (old && (old[0] !== scan_id || old[1] !== node)) (result.value = null), (all.value = false), opened.clear();
    const j = cancellable("tree.purposes", { scan_id, node, places: PLACES });
    job = j;
    j.promise.then((r) => r && (result.value = r)).catch((e: unknown) => (failed.value = e instanceof Error ? e.message : String(e)));
  },
  { immediate: true },
);
onScopeDispose(() => job?.cancel());

const opened = reactive(new Map<string, boolean>());
const groups = computed(() => {
  const list = result.value?.groups ?? [];
  const own = purposeColors(list, result.value?.class_version ?? 0, colors.value);
  return list.map((g, i) => ({ ...g, color: own[i]!, open: g.places.length ? (opened.get(g.purpose) ?? i < OPEN) : null }));
});
const listed = computed(() => (all.value || groups.value.length <= MOST + 1 ? groups.value : groups.value.slice(0, MOST)));
const rest = computed(() => groups.value.slice(listed.value.length));
const sum = (list: readonly { bytes: number }[]) => list.reduce((a, g) => a + g.bytes, 0);
const name = computed(() => props.s.node.name.split(/[\\/]/).filter(Boolean).pop() ?? props.s.node.name);

/** What the rules call the places they put there (path.marks; `name` is what is in it, not that). */
const byRule = computed(() => (result.value?.groups ?? []).flatMap((g) => g.places.filter((p) => p.by === "rule").map((p) => p.node)));
const marks = usePathMarks(() => ({ scanId: props.scanId, generation: result.value?.generation ?? 0, nodes: byRule.value }));
const ruleName = (node: number) => placeAtEnd(marks.value[byRule.value.indexOf(node)])?.name;

/** What put it there: the rule's or the look's words, else where it lies or what its files are. */
function because(p: PurposePlace): string {
  if (p.by === "rule") {
    const name = ruleName(p.node);
    return name ? t("{name} · 按规则", { name }) : t("按规则");
  }
  if (p.by === "contents") return p.name ? t("看起来是{what}", { what: p.name }) : t("看里面的文件");
  return p.by === "place" ? t("放在软件或系统的地方") : t("散放的文件");
}
</script>

<template>
  <section class="cstat purposes">
    <header class="cstat-head">
      <h3 class="cstat-title" :title="s.path">{{ name }}</h3>
      <span class="cstat-total mono">{{ fmtSize(result?.bytes ?? s.node.alloc) }}</span>
    </header>
    <slot name="switch" />
    <div v-if="failed" class="muted" role="alert">{{ failed }}</div>
    <div v-else-if="!result" class="muted">{{ t("正在读取…") }}</div>
    <template v-else>
      <div class="cstat-stack" aria-hidden="true"><span v-for="g in groups" :key="g.purpose" :style="{ flexGrow: g.share, background: g.color }" /></div>
      <ul class="purposes-list">
        <li v-for="g in listed" :key="g.purpose" v-point="{ view: viewId, purpose: g.purpose, nodes: [s.node.id], generation: result.generation, color: g.color }" :data-purpose="g.purpose">
          <button class="purpose-row" :aria-expanded="g.open ?? undefined" :disabled="g.open === null" @click="opened.set(g.purpose, !g.open)">
            <Icon :name="g.open ? 'chevronDown' : 'chevronRight'" :size="12" />
            <span class="swatch" :style="{ background: g.color }" />
            <span class="cstat-name">{{ g.name }}</span>
            <span class="mono">{{ fmtSize(g.bytes) }}</span>
            <span class="cstat-pct mono">{{ fmtShare(g.bytes, result.bytes) }}</span>
          </button>
          <ul v-if="g.open" class="purpose-places">
            <li v-for="p in g.places" :key="p.node" :data-node="p.node">
              <button v-point="{ view: viewId, name: splitPath(p.path).at(-1), nodes: [p.node], generation: result.generation, color: g.color }" :title="t('在图上定位')" @click="reveal(viewId, p.node)">
                <KnownPath class="purpose-path" :parts="splitPath(p.path)" fit tail :title="p.path" />
                <span class="mono">{{ fmtSize(p.bytes) }}</span>
                <span class="purpose-why">{{ p.partly ? t("{what} · 只是里面的一部分", { what: because(p) }) : because(p) }}</span>
              </button>
            </li>
            <li v-if="g.more" class="purpose-more">{{ t("另有 {n} 处，共 {size}", { n: fmtInt(g.more), size: fmtSize(g.more_bytes) }) }}</li>
          </ul>
        </li>
        <li v-if="rest.length">
          <button class="purpose-row rest" aria-expanded="false" @click="all = true">
            <Icon name="chevronRight" :size="12" />
            <span class="swatch" :style="{ background: colors.top('other') }" />
            <span class="cstat-name">{{ t("其余 {n} 种用途", { n: rest.length }) }}</span>
            <span class="mono">{{ fmtSize(sum(rest)) }}</span>
            <span class="cstat-pct mono">{{ fmtShare(sum(rest), result.bytes) }}</span>
          </button>
        </li>
      </ul>
      <p class="contents-note">{{ t("每个文件只算在一类里。先听路径规则的，规则不认得的看里面有什么。只说是什么，不代表能不能删。") }}</p>
    </template>
  </section>
</template>
