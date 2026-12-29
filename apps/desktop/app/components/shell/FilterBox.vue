<!-- Filter box (UI-MAIN-17, W3): live syntax colouring, completion panel, error bar, cheat-sheet row;
     the icon opens a menu of the two languages (lib/filterSyntax.ts). One per view (split panes each
     have their own, `pane` names it). The words are in lib/filterText.ts. -->
<script setup lang="ts">
import { computed, nextTick, onScopeDispose, ref, watch } from "vue";

import Icon from "@/components/ui/Icon.vue";
import { classHexNow } from "@/lib/classes";
import { filterInputId } from "@/lib/filterInput";
import { ATTR_OF_LETTER, cheats, filterPlaceholder, type FilterSyntax, nameHelp, syntaxExample, syntaxLabel, SYNTAXES, wordHelp } from "@/lib/filterSyntax";
import { ATTR_LETTER, attrLabel, colourSegments, contextBadge, contextLabel, diagnosticText, unitLabel } from "@/lib/filterText";
import { t } from "@/lib/i18n";
import { defaultFilterSyntax, editFilter, focusPane, switchFilterSyntax } from "@/state/actions";
import { get, useApp } from "@/state/store";

const props = defineProps<{ viewId: string | null; disabled?: boolean; pane?: string }>();

const input = ref<HTMLInputElement | null>(null);
const mirror = ref<HTMLPreElement | null>(null);
const text = useApp((s) => (props.viewId ? (s.views[props.viewId]?.filterText ?? "") : ""));
const parse = useApp((s) => (props.viewId ? (s.views[props.viewId]?.parse ?? null) : null));
const syntax = useApp((s) => (props.viewId ? s.views[props.viewId]?.filterSyntax : undefined) ?? defaultFilterSyntax(s));
const classes = useApp((s) => s.vocab?.classes ?? []);
// what a plugin filled in is marked until the user changes it (docs/plugins.md, section 5.2)
const filterBy = useApp((s) => (props.viewId ? s.views[props.viewId]?.filterBy : undefined));
const focused = ref(false);
const active = ref(0);
const closed = ref(false);
const inputId = computed(() => filterInputId(props.viewId));

// the input is not bound: what the user types stays while the store catches up
watch(
  [text, () => props.viewId, input],
  () => {
    if (input.value && input.value.value !== text.value) input.value.value = text.value;
  },
  { immediate: true, flush: "post" },
);

const completion = computed(() => parse.value?.completion ?? null);
const candidates = computed(() => completion.value?.candidates ?? []);
/** There is something to pick: not only what is typed already. */
const offering = computed(() => candidates.value.length > 0 && !(candidates.value.length === 1 && candidates.value[0] === completion.value?.typed));
const errors = computed(() => (parse.value?.diagnostics ?? []).filter((d) => d.severity === "error"));
/** Valid, but it looks like the other language (`*.mp4;*.mkv` read the Everything way). */
const hint = computed(() => (errors.value.length ? undefined : parse.value?.diagnostics.find((d) => d.code === "other_syntax")));
const panelOpen = computed(() => focused.value && !closed.value && !!parse.value && (offering.value || errors.value.length > 0 || !!hint.value));
const badge = computed(() => (completion.value ? contextBadge(completion.value.context, syntax.value) : undefined));
const segments = computed(() => colourSegments(text.value, parse.value));

function onInput(immediate = false): void {
  const el = input.value;
  if (!props.viewId || !el) return;
  closed.value = false;
  active.value = 0;
  void editFilter(props.viewId, el.value, el.selectionStart, immediate);
}

function accept(k: number): void {
  const c = completion.value;
  const el = input.value;
  if (!c || !el) return;
  const cand = candidates.value[k];
  if (cand === undefined) return;
  const v = el.value;
  el.value = v.slice(0, c.start) + cand + v.slice(c.end);
  const pos = c.start + cand.length;
  el.setSelectionRange(pos, pos);
  onInput(true);
}

// only the keys handled here stay here: Ctrl+K, Ctrl+T, Ctrl+Tab… still reach the window
// (single-key shortcuts are already ignored by the shell while a text field has the focus)
function onKey(e: KeyboardEvent): void {
  const n = offering.value ? candidates.value.length : 0;
  if (panelOpen.value && n) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      active.value = (active.value + (e.key === "ArrowDown" ? 1 : -1) + n) % n;
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      accept(active.value);
      return;
    }
  }
  if (e.key === "Escape" || e.key === "Enter") e.stopPropagation();
  if (e.key === "Escape") {
    e.preventDefault();
    if (panelOpen.value) closed.value = true;
    else if (input.value?.value) {
      input.value.value = "";
      onInput(true);
    } else input.value?.blur();
  } else if (e.key === "Enter") onInput(true);
}

let blurring: ReturnType<typeof setTimeout> | undefined;
function onFocus(): void {
  clearTimeout(blurring); // back from the language menu before the panel was gone
  focused.value = true;
  const viewId = props.viewId;
  const tab = get().tabs.find((x) => viewId && x.viewIds.includes(viewId));
  if (tab && viewId && tab.viewIds.length > 1) focusPane(tab.id, tab.viewIds.indexOf(viewId));
}

// a click in the panel lands before the panel goes
const onBlur = () => (blurring = setTimeout(() => (focused.value = false), 120));

function clear(): void {
  if (input.value) input.value.value = "";
  onInput(true);
}

// a class name with a space is offered in quotes
const classOf = (c: string) => (completion.value?.context === "class" ? classes.value.find((x) => x.name === c.replace(/^"|"$/g, "")) : undefined);

/** What a candidate's row says beside it: a class's extensions, an attribute's letter, a unit's
 * name, what a name before a ":" or a date word means. */
function detail(c: string): string {
  const ctx = completion.value?.context;
  if (ctx === "class") return classOf(c)?.extensions.slice(0, 6).join(" ") ?? "";
  if (ctx === "attr") return ATTR_OF_LETTER[c] ? attrLabel(ATTR_OF_LETTER[c]) : ATTR_LETTER[c] ? `${attrLabel(c)} · ${ATTR_LETTER[c]}` : "";
  if (ctx === "unit") return unitLabel(c);
  if (ctx === "size" || ctx === "date") return wordHelp(c);
  return syntax.value === "everything" ? nameHelp(c) : "";
}

// ------------------------------------------------------------------ the language menu

const menuOpen = ref(false);
const menuBox = ref<HTMLDivElement | null>(null);
const closeMenu = (e: MouseEvent) => {
  if (!menuBox.value?.contains(e.target as Node)) menuOpen.value = false;
};
watch(menuOpen, async (open) => {
  if (!open) return window.removeEventListener("mousedown", closeMenu);
  window.addEventListener("mousedown", closeMenu);
  await nextTick();
  menuBox.value?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
});
onScopeDispose(() => window.removeEventListener("mousedown", closeMenu));

function pickSyntax(s: FilterSyntax): void {
  menuOpen.value = false;
  if (props.viewId) void switchFilterSyntax(props.viewId, s);
  input.value?.focus();
}

function onMenuKey(e: KeyboardEvent): void {
  if (e.key === "Escape") {
    menuOpen.value = false;
    input.value?.focus();
  } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const items = [...(menuBox.value?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    items[(at + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
  } else if (e.key === "Tab") menuOpen.value = false;
  else if (e.key !== "Enter" && e.key !== " ") return;
  e.stopPropagation();
}
</script>

<template>
  <!-- in the toolbar it counts as this wide even where it has given way to the breadcrumb (lib/toolbarFit.ts) -->
  <div :class="['filter', { disabled, 'pane-filter': pane }]" data-fit-min="220" data-fit-width="220" :data-point="pane ? undefined : 'filter'" :data-help="syntax === 'everything' ? 'filtering-everything' : 'filtering'">
    <label :for="inputId" class="sr-only">{{ pane ? t("过滤{pane}", { pane }) : t("过滤") }}</label>
    <div ref="menuBox" class="filter-syntax">
      <button
        :class="['syntax-btn', { on: menuOpen }]"
        :disabled="disabled || !viewId"
        aria-haspopup="menu"
        :aria-expanded="menuOpen"
        :aria-label="t('过滤语法：{name}', { name: syntaxLabel(syntax) })"
        :title="t('过滤语法：{name}', { name: syntaxLabel(syntax) })"
        @click="menuOpen = !menuOpen"
      >
        <Icon name="filter" />
        <span v-if="syntax === 'everything'" class="syntax-mark" aria-hidden="true">E</span>
      </button>
      <div v-if="menuOpen" class="menu syntax-menu" role="menu" :aria-label="t('过滤语法')" @keydown="onMenuKey">
        <button v-for="s in SYNTAXES" :key="s" role="menuitemradio" :aria-checked="s === syntax" class="menu-item" @click="pickSyntax(s)">
          <span class="menu-check"><Icon v-if="s === syntax" name="check" :size="14" /></span>
          <span class="syntax-text">
            <span class="syntax-name">{{ syntaxLabel(s) }} <code>{{ syntaxExample(s).code }}</code></span>
            <span class="syntax-about">{{ syntaxExample(s).about }}</span>
          </span>
        </button>
      </div>
    </div>
    <pre ref="mirror" class="filter-mirror" aria-hidden="true"><template v-for="s in segments" :key="s.start"><span v-if="s.cls !== null" :class="s.cls">{{ s.text }}</span><template v-else>{{ s.text }}</template></template></pre>
    <input
      :id="inputId"
      ref="input"
      class="filter-input"
      spellcheck="false"
      autocomplete="off"
      :disabled="disabled || !viewId"
      role="combobox"
      :aria-expanded="panelOpen"
      :aria-controls="`${inputId}-panel`"
      :aria-invalid="errors.length > 0"
      :placeholder="disabled ? t('开始扫描后可以过滤') : pane ? t('过滤此窗格') : filterPlaceholder(syntax)"
      @focus="onFocus"
      @input="onInput()"
      @keydown="onKey"
      @keyup="['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes($event.key) && onInput()"
      @click="onInput()"
      @scroll="mirror && (mirror.scrollLeft = ($event.currentTarget as HTMLInputElement).scrollLeft)"
      @blur="onBlur"
    />
    <span v-if="filterBy" class="filter-by" :title="t('插件「{name}」填的过滤：文件夹里不只有看得见的这些', { name: filterBy.name })"><Icon name="plugin" :size="12" /> {{ t("插件「{name}」填的", { name: filterBy.name }) }}</span>
    <button v-if="text" class="filter-clear" :aria-label="pane ? t('清除{pane}过滤', { pane }) : t('清除过滤')" :title="t('清除过滤（Esc）')" @mousedown.prevent @click="clear">
      <Icon name="close" :size="12" />
    </button>
    <kbd v-else-if="!pane" class="kbd filter-kbd">/</kbd>
    <div v-if="panelOpen" :id="`${inputId}-panel`" class="filter-panel" role="listbox" @mousedown.prevent>
      <template v-if="offering && completion">
        <div class="panel-head">
          <span>{{ contextLabel(completion.context) }}</span>
          <code v-if="badge" class="badge">{{ badge }}</code>
          <span class="flex" />
          <span class="hint"> <kbd class="kbd">↑</kbd><kbd class="kbd">↓</kbd> {{ t("选择") }} <kbd class="kbd">Tab</kbd> {{ t("补全") }} </span>
        </div>
        <div class="panel-list">
          <div
            v-for="(c, k) in candidates.slice(0, 50)"
            :key="c"
            role="option"
            :aria-selected="k === active"
            :class="['panel-row', { on: k === active }]"
            @mouseenter="active = k"
            @click="accept(k)"
          >
            <span v-if="classOf(c)" class="swatch" :style="{ background: classHexNow(classOf(c)!.id) }" />
            <span class="cand">{{ c }}</span>
            <span class="detail">{{ detail(c) }}</span>
            <code v-if="k === active && completion.context === 'class'" class="preview">{{ badge }}{{ c }}</code>
          </div>
        </div>
      </template>
      <div v-if="errors[0]" class="panel-error" role="alert">
        <Icon name="warning" :size="14" />
        <code>{{ errors[0].text || "∅" }}</code>
        <span>{{ errors.length > 1 ? t("{error}（还有 {n} 处）", { error: diagnosticText(errors[0]), n: errors.length - 1 }) : diagnosticText(errors[0]) }}</span>
      </div>
      <div v-else-if="hint" class="panel-hint">
        <Icon name="info" :size="14" />
        <code>{{ hint.text }}</code>
        <span>{{ diagnosticText(hint) }}</span>
      </div>
      <div class="panel-cheats">
        <span v-for="c in cheats(syntax)" :key="c.label">{{ c.label }} <code v-for="p in c.parts" :key="p.text" :class="p.cls">{{ p.text }}</code></span>
      </div>
    </div>
  </div>
</template>
