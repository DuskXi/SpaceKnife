<!-- Breadcrumb with path editing (UI-MAIN-14…16): Ctrl+L (the shell sends sk:edit-path) or a click on
     the last segment edits the path; Enter goes there, Esc stops. -->
<script setup lang="ts">
import { computed, nextTick, onScopeDispose, ref, watch } from "vue";

import KnownPath from "@/components/ui/KnownPath.vue";
import { usePathMarks } from "@/composables/usePathMarks";
import { t } from "@/lib/i18n";
import { crumbSpans } from "@/lib/knownPath";
import { rootMark } from "@/lib/places";
import { type Crumb, crumbLabel, CRUMBS_MIN, fullPath } from "@/lib/toolbar";
import { call, viewCall } from "@/state/actions";
import { activeTab, useApp } from "@/state/store";

const props = defineProps<{ viewId: string | null }>();
const EMPTY: Crumb[] = [];
const view = useApp((s) => (props.viewId ? s.views[props.viewId] : undefined));
const tab = useApp((s) => activeTab(s));
const scan = useApp((s) => (tab.value.scanId ? s.scans[tab.value.scanId] : undefined));
const place = computed(() => rootMark(scan.value?.roots[0]));
const editing = ref(false);
const error = ref("");
const input = ref<HTMLInputElement | null>(null);
const crumbs = computed(() => view.value?.info?.breadcrumb ?? EMPTY);
const atRoot = computed(() => crumbs.value.length <= 1);
const whole = computed(() => scan.value?.roots.length === 1 && scan.value.roots[0]!.whole_volume);

const onEdit = () => (editing.value = true);
window.addEventListener("sk:edit-path", onEdit);
onScopeDispose(() => window.removeEventListener("sk:edit-path", onEdit));
watch(editing, async (now) => {
  if (!now) return;
  await nextTick();
  if (input.value) {
    input.value.value = fullPath(crumbs.value, tab.value.title);
    input.value.select();
  }
});

async function go(): Promise<void> {
  const path = input.value?.value.trim() ?? "";
  const scanId = tab.value.scanId;
  if (!path || !scanId) return;
  try {
    const found = await call("tree.find", { scan_id: scanId, path });
    if (!found.node) {
      error.value = t("路径不存在，或不在本次扫描范围内");
      return;
    }
    await viewCall(props.viewId, "view.zoom", { key: found.node.id });
    editing.value = false;
    error.value = "";
  } catch (e) {
    error.value = String(e);
  }
}

function onKey(e: KeyboardEvent): void {
  e.stopPropagation();
  if (e.key === "Enter") void go();
  if (e.key === "Escape") {
    editing.value = false;
    error.value = "";
  }
}
const onBlur = () => setTimeout(() => (editing.value = false), 150);

async function jumpUp(steps: number): Promise<void> {
  for (let s = 0; s < steps; s++) await viewCall(props.viewId, "view.up");
}
const names = computed(() => crumbs.value.map((c, i) => crumbLabel(c, i, !!whole.value, tab.value.title)));
// the known places it leads through; what stands for several items (「N 个小项」) is no part of a path
const marks = usePathMarks(() => ({ scanId: view.value?.state.scan_id, generation: view.value?.info?.generation ?? 0, nodes: crumbs.value.length ? [view.value!.state.zoom_node] : [] }));
const folders = computed(() => crumbs.value.filter((c) => !/^(small|more):/.test(c.label)).length);
const spans = computed(() => crumbSpans(marks.value[0], folders.value));
function onCrumb(i: number): void {
  if (i === crumbs.value.length - 1) editing.value = true;
  else void jumpUp(crumbs.value.length - 1 - i);
}
</script>

<template>
  <div v-if="editing" class="crumb-edit">
    <input ref="input" spellcheck="false" :aria-label="t('路径')" :aria-invalid="!!error" @keydown="onKey" @blur="onBlur" />
    <span v-if="error" class="crumb-error">{{ error }}</span>
  </div>
  <KnownPath
    v-else-if="names.length"
    look="crumbs"
    data-point="breadcrumbs"
    :aria-label="t('当前位置')"
    :data-fit-min="CRUMBS_MIN"
    :parts="names"
    :spans="spans"
    fit
    :root-short="/^[A-Za-z]:/.exec(names[0]!)?.[0]"
    :icon="place?.icon ?? 'drive'"
    :icon-class="place ? ['tab-place', place.tone] : undefined"
    :last-label="t('{name}，编辑路径（Ctrl+L）', { name: names[names.length - 1]! })"
    @pick="onCrumb"
  >
    <span v-if="atRoot && whole" class="crumb-note">{{ t("整个卷") }}</span>
  </KnownPath>
  <nav v-else class="crumbs" data-point="breadcrumbs" :aria-label="t('当前位置')" :data-fit-min="CRUMBS_MIN" />
</template>
