<!-- The page of the open plugin, at the right of the window or in a tab of its own: the title bar is the program's (which
     plugin it is, where it comes from, stop and close), the rest is the place of the plugin's own
     web view, which the shell lays over it (docs/plugins.md, section 2.1). -->
<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, watch } from "vue";

import PluginAdvisories from "@/components/plugins/PluginAdvisories.vue";
import ColumnResizer from "@/components/shell/ColumnResizer.vue";
import PluginIcon from "@/components/plugins/PluginIcon.vue";
import Icon from "@/components/ui/Icon.vue";
import { covered } from "@/lib/floats";
import { t } from "@/lib/i18n";
import { sourceBadge, unread } from "@/lib/plugins";
import { columnWidth } from "@/lib/scanPage";
import { closePlugin, hidePlugin, lookAtQuestion, makeView, movePlugin, pluginInSight, pluginSeen, reopenPlugin, savePluginFile, switchOffPlugin, unlockKeys } from "@/state/plugins";
import { useApp } from "@/state/store";

const plugin = useApp((s) => s.plugin);
const width = useApp((s) => s.inspectorWidth);
const passphrase = ref("");
watch(
  () => plugin.value?.unlock,
  (u) => u || (passphrase.value = ""),
);
const shown = useApp((s) => pluginInSight(s));
const inTab = computed(() => plugin.value?.at === "tab");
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
function follow(): void {
  queued = false;
  const e = place.value;
  if (!e || !plugin.value) return;
  const r = e.getBoundingClientRect();
  const at = { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
  if (plugin.value.phase === "opening" && !plugin.value.view && shown.value && at.width > 0) {
    void makeView(at, hex(getComputedStyle(e).backgroundColor)).then(later);
    return;
  }
  if (!plugin.value.view) return;
  const visible = shown.value && at.width > 0 && at.height > 0 && !covered(r) && !typingKey();
  const now = JSON.stringify([plugin.value.view, at, visible]);
  if (now === told) return;
  told = now;
  // hidden: it stays where it was, a view without a size may stop drawing for good
  window.sk.plugins?.place(at.width > 0 ? at : { x: 0, y: 0, width: 1, height: 1 }, visible);
}
function later(): void {
  if (queued) return;
  queued = true;
  requestAnimationFrame(follow);
}

const size = new ResizeObserver(later);
const changes = new MutationObserver(later);
onMounted(() => {
  size.observe(document.body);
  if (place.value) size.observe(place.value);
  // menus, dialogs and notices come and go, and move, as elements of the page
  changes.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "hidden"] });
  window.addEventListener("resize", later);
  // at once, not with the next frame: the first letters count too
  window.addEventListener("focusin", follow);
  window.addEventListener("focusout", later);
  later();
});
onScopeDispose(() => {
  size.disconnect();
  changes.disconnect();
  window.removeEventListener("resize", later);
  window.removeEventListener("focusin", follow);
  window.removeEventListener("focusout", later);
});
watch([plugin, shown, width, inTab], later, { flush: "post" });

const focusView = () => window.sk.plugins?.focus(true);
</script>

<template>
  <div v-if="plugin" v-show="shown" :class="['plugin-column', { 'in-tab': inTab }]" :style="inTab ? undefined : columnWidth(width)">
    <ColumnResizer v-if="!inTab" />
    <aside class="inspector plugin-panel" :aria-label="t('插件「{name}」', { name: plugin.name })">
      <div class="inspector-head">
        <div class="plugin-title">
          <PluginIcon :icon="plugin.icon" />
          <span class="plugin-name">{{ plugin.name }}</span>
          <span :class="['set-badge', { warn: plugin.source !== 'official' }]">{{ t("插件 · {source}", { source: sourceBadge(plugin.source) }) }}</span>
        </div>
        <div class="inspector-tools">
          <button v-if="plugin.opens.length > 1" class="icon-btn small" :aria-label="inTab ? t('放到右侧的面板里') : t('在标签页里打开')" :title="inTab ? t('放到右侧的面板里') : t('在标签页里打开')" @click="movePlugin(inTab ? 'panel' : 'tab')">
            <Icon :name="inTab ? 'sidebar' : 'windowMaximize'" />
          </button>
          <button v-if="!inTab" class="icon-btn small" :aria-label="t('显示详情栏，插件继续运行')" :title="t('显示详情栏，插件继续运行')" @click="hidePlugin(true)">
            <Icon name="sidebar" />
          </button>
          <button class="icon-btn small" :aria-label="t('关闭插件')" :title="t('关闭插件')" @click="closePlugin()">
            <Icon name="close" />
          </button>
        </div>
      </div>
      <PluginAdvisories v-if="unread(plugin.advisories).length" brief class="plugin-panel-told" :advisories="unread(plugin.advisories)">
        <button class="ghost small" @click="switchOffPlugin()">{{ t("停用") }}</button>
        <button class="ghost small" @click="pluginSeen()">{{ t("知道了") }}</button>
      </PluginAdvisories>
      <div v-if="plugin.phase === 'silent'" class="plugin-notice-bar" role="alert">
        <span>{{ t("它没有响应") }}</span>
        <button class="ghost small" @click="closePlugin(true)">{{ t("停掉") }}</button>
      </div>
      <form v-if="plugin.unlock && plugin.phase !== 'ended'" class="plugin-notice-bar plugin-unlock" role="alert" @submit.prevent="unlockKeys(passphrase)">
        <span>{{ t("它要用你的密钥，密钥用口令加密着。这次启动只问一次") }}</span>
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
        <span v-if="plugin.phase === 'opening'" class="muted small">{{ t("正在打开…") }}</span>
      </div>
    </aside>
  </div>
</template>
