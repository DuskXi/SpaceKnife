<!-- The page of the open plugin, in a column beside the picture, a strip
     below it or a tab of its own: the title bar is the program's (which
     plugin it is, where it comes from, stop and close), the rest is the place of the plugin's own
     web view, which the shell lays over it (docs/plugins.md, section 2.1). -->
<script setup lang="ts">
import { computed, nextTick, onMounted, onScopeDispose, ref, watch } from "vue";

import PluginAdvisories from "@/components/plugins/PluginAdvisories.vue";
import PluginBusyBar from "@/components/plugins/PluginBusyBar.vue";
import PluginLoading from "@/components/plugins/PluginLoading.vue";
import PluginPlacer from "@/components/plugins/PluginPlacer.vue";
import PluginResizer from "@/components/plugins/PluginResizer.vue";
import PluginIcon from "@/components/plugins/PluginIcon.vue";
import PluginWhere from "@/components/plugins/PluginWhere.vue";
import Icon from "@/components/ui/Icon.vue";
import { covered, room } from "@/lib/floats";
import { t } from "@/lib/i18n";
import { sourceBadge, unread } from "@/lib/plugins";
import { clampPlugin } from "@/lib/pluginSize";
import { giveKeys, inSight, keysBack, putAway } from "@/state/pluginShow";
import { closePlugin, hidePlugin, lookAtQuestion, makeView, pluginInSight, pluginSeen, reopenPlugin, savePluginFile, switchOffPlugin, unlockKeys } from "@/state/plugins";
import { activeTab, set, useApp } from "@/state/store";

const plugin = useApp((s) => s.plugin);
const passphrase = ref("");
const dragged = useApp((s) => s.quoteDrag);
watch(
  () => plugin.value?.unlock,
  (u) => u || (passphrase.value = ""),
);
const shown = useApp((s) => pluginInSight(s));
const inTab = computed(() => plugin.value?.at === "tab");
// as the user has it, as far as there is room: what is beside the picture leaves it some
const windowSize = ref({ w: window.innerWidth, h: window.innerHeight });
const measure = () => (windowSize.value = { w: window.innerWidth, h: window.innerHeight });
window.addEventListener("resize", measure);
onScopeDispose(() => window.removeEventListener("resize", measure));
const details = useApp((s) => (s.plugin?.at === "left" && activeTab(s).kind === "scan" && !s.inspectorHidden ? s.inspectorWidth : 0));
const size = computed(() => {
  const p = plugin.value;
  if (!p || p.at === "tab") return undefined;
  const { width, height } = clampPlugin(p, windowSize.value, details.value);
  return p.at === "bottom" ? { "--plugin-h": `${height}px` } : { "--inspector-w": `${width}px` };
});
const place = ref<HTMLElement | null>(null);

const hex = (rgb: string): string => {
  const n = rgb.match(/\d+(\.\d+)?/g)?.slice(0, 3).map((x) => Math.round(Number(x)));
  return n?.length === 3 ? `#${n.map((x) => x.toString(16).padStart(2, "0")).join("")}` : "#ffffff";
};

// while a key is typed into the program there is no plugin's page that could draw the keyboard to it
const typingKey = () => document.activeElement?.matches('input[type="password"]') === true;

// where the view is and whether it is seen, told to the shell when it changes
let told = "";
let queued = false;
/** Two are enough for a page to count as seen (Electron 44, at 125 %); one is not. */
const CORNER = 4;
let wasThere = false;
/** where it was last, for when it goes on without being seen */
let lastAt = { x: 0, y: 0, width: 320, height: 600 };
// what floats at the foot of the window is in the middle of what is left, or up in a tab's toolbar
const root = document.documentElement;
function makeRoom(): void {
  const ours = room();
  const off = { left: ours.left, right: window.innerWidth - ours.right, bottom: window.innerHeight - ours.bottom };
  for (const [side, px] of Object.entries(off)) {
    const to = `${shown.value ? Math.round(px) : 0}px`;
    if (root.style.getPropertyValue(`--sk-off-${side}`) !== to) root.style.setProperty(`--sk-off-${side}`, to);
  }
  root.classList.toggle("sk-plugin-tab", shown.value && inTab.value);
}
function follow(): void {
  queued = false;
  makeRoom();
  const e = place.value;
  if (!e || !plugin.value) return;
  const r = e.getBoundingClientRect();
  const at = { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
  if (at.width > 0 && at.height > 0) lastAt = at;
  // As large as it is, all but a corner of it out of the window: a page that is hidden, or wholly
  // outside, is slowed down by the web view, and this one is loading, or at work while it is put away
  // (docs/plugins.md, section 5.7)
  const beside = { ...lastAt, x: windowSize.value.w - CORNER, y: windowSize.value.h - CORNER };
  if (plugin.value.phase === "opening" && !plugin.value.view && shown.value && at.width > 0) {
    void makeView(beside, hex(getComputedStyle(e).backgroundColor)).then(later);
    return;
  }
  if (!plugin.value.view) return;
  const loading = !!plugin.value.loading;
  const there = shown.value && at.width > 0 && at.height > 0 && !loading;
  const under = there && covered(r);
  const typing = typingKey();
  // what lies over it is seen at once where it is, and over a picture of the page as soon as there
  // is one; the page itself is taken away with that. Not beside a question of the program's: the
  // page knows when that comes, and could have a word on it ready there
  if (under && !typing && !plugin.value.question?.dialog && seen === plugin.value.view && !still.value) return void takePicture(plugin.value.view);
  if (!under) taking = null;
  const visible = there && !under && !typing;
  const goesOn = !visible && !typing && (loading || !!plugin.value.busy);
  // (also when nothing else changes with it: it was out of the window already, with something over it)
  if (wasThere && !there) putAway();
  wasThere = there;
  const now = JSON.stringify([plugin.value.view, goesOn ? beside : at, visible, goesOn]);
  if (now !== told) {
    told = now;
    // the keyboard doesn't stay with a page that nobody sees
    // (nor is a password typed there, whatever put the focus into its field)
    if (seen && there && (goesOn || typing)) keysBack();
    seen = visible ? plugin.value.view : "";
    set({ pluginOnTop: visible });
    // hidden: it stays where it was, a view without a size may stop drawing for good
    window.sk.plugins?.place(goesOn ? beside : at.width > 0 ? at : { x: 0, y: 0, width: 1, height: 1 }, visible || goesOn);
    if (visible) inSight();
  }
  // (the view takes a moment to be drawn again: the picture lies under it till then)
  if (visible && still.value && !clearing) clearing = window.setTimeout(() => ((clearing = 0), seen && (still.value = "")), 300);
}

/** The page as it was when something came to lie over it; kept in memory, for as long as that. */
const still = ref("");
/** the view that is on the screen now */
let seen = "";
let taking: string | null = null;
let clearing = 0;
/** No picture within this: the page goes without one. */
const PICTURE_WITHIN_MS = 200;
async function takePicture(view: string): Promise<void> {
  if (taking === view) return;
  taking = view;
  const late = new Promise<string>((ok) => setTimeout(() => ok(""), PICTURE_WITHIN_MS));
  let url = await Promise.race([window.sk.plugins?.picture().catch(() => "") ?? "", late]);
  if (url) {
    const img = new Image();
    img.src = url;
    await img.decode().catch(() => (url = "")); // else a frame without anything; one that is no picture is not shown
  }
  if (taking !== view) return; // nothing lies over it any more, or it is gone
  taking = null;
  seen = "";
  still.value = url;
  await nextTick();
  requestAnimationFrame(follow);
}
function later(): void {
  if (queued) return;
  queued = true;
  requestAnimationFrame(follow);
}

const resized = new ResizeObserver(later);
const changes = new MutationObserver(later);
onMounted(() => {
  resized.observe(document.body);
  if (place.value) resized.observe(place.value);
  // menus, dialogs and notices come and go, and move, as elements of the page
  changes.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "hidden"] });
  window.addEventListener("resize", later);
  // at once, not with the next frame: the first letters count too
  window.addEventListener("focusin", follow);
  window.addEventListener("focusout", later);
  later();
});
onScopeDispose(() => {
  resized.disconnect();
  changes.disconnect();
  window.removeEventListener("resize", later);
  window.removeEventListener("focusin", follow);
  window.removeEventListener("focusout", later);
});
watch([plugin, shown, size, inTab], later, { flush: "post" });
watch(
  () => plugin.value?.view,
  () => ((still.value = ""), (taking = null)),
);
onScopeDispose(() => {
  for (const side of ["left", "right", "bottom"]) root.style.removeProperty(`--sk-off-${side}`);
  root.classList.remove("sk-plugin-tab");
  set({ pluginOnTop: false });
});

/** Tab reached the view's place: the keyboard goes over. The focus doesn't stay here, or it would
 *  go over again each time the window gets it back: what the user then types is the window's. */
function focusView(): void {
  if (plugin.value?.loading) return; // nobody sees the page yet: what is typed isn't for it
  place.value?.blur();
  giveKeys();
}
</script>

<template>
  <div v-if="plugin" v-show="shown" :class="['plugin-column', inTab ? 'in-tab' : `at-${plugin.at}`]" :style="size">
    <PluginResizer :room="windowSize" :details="details" />
    <aside class="inspector plugin-panel" :aria-label="t('插件「{name}」', { name: plugin.name })">
      <PluginPlacer class="inspector-head">
        <div class="plugin-title">
          <PluginIcon :icon="plugin.icon" />
          <span class="plugin-name">{{ plugin.name }}</span>
          <span :class="['set-badge', { warn: plugin.source !== 'official' }]">{{ t("插件 · {source}", { source: plugin.developing ? t("开发中，未经审核") : sourceBadge(plugin.source) }) }}</span>
        </div>
        <div class="inspector-tools">
          <PluginWhere />
          <button v-if="!inTab" class="icon-btn small" :aria-label="plugin.at === 'right' ? t('显示详情栏，插件继续运行') : t('收起，插件继续运行')" :title="plugin.at === 'right' ? t('显示详情栏，插件继续运行') : t('收起，插件继续运行')" @click="hidePlugin(true)">
            <Icon :name="plugin.at === 'right' ? 'sidebar' : 'minus'" />
          </button>
          <button class="icon-btn small" :aria-label="t('关闭插件')" :title="t('关闭插件')" @click="closePlugin()">
            <Icon name="close" />
          </button>
        </div>
      </PluginPlacer>
      <PluginAdvisories v-if="unread(plugin.advisories).length" brief class="plugin-panel-told" :advisories="unread(plugin.advisories)">
        <button class="ghost small" @click="switchOffPlugin()">{{ t("停用") }}</button>
        <button class="ghost small" @click="pluginSeen()">{{ t("知道了") }}</button>
      </PluginAdvisories>
      <div v-if="plugin.phase === 'silent'" class="plugin-notice-bar" role="alert">
        <span>{{ t("它没有响应") }}</span>
        <button class="ghost small" @click="closePlugin(true)">{{ t("停掉") }}</button>
      </div>
      <form v-if="plugin.unlock && plugin.phase !== 'ended'" class="plugin-notice-bar plugin-unlock" role="alert" @submit.prevent="unlockKeys(passphrase)">
        <span>{{ t("它要用你的密钥，密钥用口令加密着。这次启动只问一次；插件自己的页面不会问你口令") }}</span>
        <span class="plugin-input">
          <input v-model="passphrase" class="set-text-input" type="password" autocomplete="off" :aria-label="t('口令')" :placeholder="t('口令')" />
          <button class="ghost small" type="submit" :disabled="!passphrase">{{ t("解锁") }}</button>
          <button class="ghost small" type="button" @click="unlockKeys(null)">{{ t("这次不用") }}</button>
        </span>
        <span v-if="plugin.unlock !== true" class="set-error">{{ plugin.unlock }}</span>
      </form>
      <div v-if="plugin.question && !plugin.question.dialog && plugin.phase !== 'ended'" class="plugin-notice-bar" role="alert">
        <span v-if="plugin.question.scan">{{ plugin.question.scan.places.length === 1 ? t("它要扫描 {path}", { path: plugin.question.scan.places[0]!.path }) : t("它要扫描 {n} 个地方", { n: plugin.question.scan.places.length }) }}</span>
        <span v-else>{{ t("它要把 {n} 项放进删除篮", { n: plugin.question.stage?.items.length ?? 0 }) }}</span>
        <button class="ghost small" @click="lookAtQuestion()">{{ t("看看…") }}</button>
      </div>
      <div v-if="plugin.save && plugin.phase !== 'ended'" class="plugin-notice-bar" role="alert">
        <span>{{ t("它要把结果存成「{name}」", { name: plugin.save.name }) }}</span>
        <button class="ghost small" @click="savePluginFile(plugin.save.request, plugin.save.name)">{{ t("选位置…") }}</button>
        <button class="ghost small" @click="savePluginFile(plugin.save.request, null)">{{ t("不存") }}</button>
      </div>
      <div v-if="plugin.phase === 'ended'" class="plugin-ended" role="alert">
        <p>{{ plugin.message }}</p>
        <button class="ghost small" @click="reopenPlugin()">{{ t("重新打开") }}</button>
      </div>
      <!-- the shell's view lies exactly over this; Tab into it hands the keyboard over -->
      <div v-else ref="place" class="plugin-place" tabindex="0" :aria-label="t('插件的界面')" @focus="focusView">
        <PluginLoading v-if="plugin.loading" :key="plugin.id" />
        <img v-if="still && !plugin.question?.dialog" class="plugin-still" :src="still" alt="" />
        <div v-if="dragged" :class="['quote-zone', { on: dragged.over }]" role="status">{{ dragged.over ? t("松手，引用到「{name}」", { name: plugin.name }) : t("拖到这里，引用到「{name}」", { name: plugin.name }) }}</div>
      </div>
      <PluginBusyBar v-if="plugin.phase !== 'ended'" />
    </aside>
  </div>
</template>
