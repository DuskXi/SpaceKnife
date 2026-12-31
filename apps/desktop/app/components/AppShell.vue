<!-- The window's layout (App.tsx in the Electron renderer): title bar, toolbar, the active tab's page,
     log panel, status bar, and the layers above them (palette, menus, dialogs). Boots the connection
     to the backend and listens for the global shortcuts (state/shortcuts.ts). -->
<script setup lang="ts">
import { computed, onMounted, onScopeDispose } from "vue";

import HelpPage from "@/components/pages/HelpPage.vue";
import MachinePage from "@/components/pages/MachinePage.vue";
import ScanPage from "@/components/pages/ScanPage.vue";
import SettingsPage from "@/components/pages/SettingsPage.vue";
import StartPage from "@/components/pages/StartPage.vue";
import PluginPanel from "@/components/plugins/PluginPanel.vue";
import PluginPointer from "@/components/plugins/PluginPointer.vue";
import PluginQuote from "@/components/plugins/PluginQuote.vue";
import PluginScanDialog from "@/components/plugins/PluginScanDialog.vue";
import PluginStageDialog from "@/components/plugins/PluginStageDialog.vue";
import PluginSwitchDialog from "@/components/plugins/PluginSwitchDialog.vue";
import BrowserLayer from "@/components/shell/BrowserLayer.vue";
import ContextMenu from "@/components/shell/ContextMenu.vue";
import ExportDialog from "@/components/shell/ExportDialog.vue";
import FullDiskAccessDialog from "@/components/shell/FullDiskAccessDialog.vue";
import LogPanel from "@/components/shell/LogPanel.vue";
import EdgeHints from "@/components/shell/EdgeHints.vue";
import OpToast from "@/components/shell/OpToast.vue";
import Palette from "@/components/shell/Palette.vue";
import StatusBar from "@/components/shell/StatusBar.vue";
import TitleBar from "@/components/shell/TitleBar.vue";
import Toolbar from "@/components/shell/Toolbar.vue";
import UpdateLeaving from "@/components/shell/UpdateLeaving.vue";
import UpdatePrompt from "@/components/shell/UpdatePrompt.vue";
import WindowButtons from "@/components/shell/WindowButtons.vue";
import { inBrowser } from "@/lib/host";
import { t } from "@/lib/i18n";
import { boot } from "@/state/actions";
import { pointerAway } from "@/state/pluginHover";
import { userActs } from "@/state/plugins";
import { onKey } from "@/state/shortcuts";
import { activeTab, useApp } from "@/state/store";
import { visibleSurface } from "@/state/updates";

const tab = useApp((s) => activeTab(s));
const plugin = useApp((s) => s.plugin !== null);
const below = useApp((s) => s.plugin?.at === "bottom");
const conn = useApp((s) => s.conn);
const message = useApp((s) => s.connMessage);
const toastText = useApp((s) => s.toast);
const paletteOpen = useApp((s) => s.paletteOpen);
const updateDialog = useApp((s) => visibleSurface(s.update, s.updateOpen, s.updating?.leaving) === "dialog");
// a modal layer above the window: nothing behind it takes the focus or the pointer
const inert = computed(() => paletteOpen.value || updateDialog.value);

const ACTS = ["pointerdown", "pointermove", "pointerup", "pointercancel", "mousedown", "click", "dblclick", "contextmenu", "wheel", "keydown"];
onMounted(() => {
  void boot();
  window.addEventListener("keydown", onKey);
  for (const e of ACTS) window.addEventListener(e, userActs, { capture: true, passive: e === "wheel" || e === "pointermove" });
  document.documentElement.addEventListener("pointerleave", pointerAway);
});
onScopeDispose(() => {
  window.removeEventListener("keydown", onKey);
  for (const e of ACTS) window.removeEventListener(e, userActs, { capture: true });
  document.documentElement.removeEventListener("pointerleave", pointerAway);
});
</script>

<template>
  <div class="app" :inert="inert || undefined">
    <TitleBar />
    <Toolbar />
    <div :class="['app-main', { 'plugin-below': below }]">
      <ScanPage v-if="tab.kind === 'scan'" :tab="tab" />
      <SettingsPage v-else-if="tab.kind === 'settings'" />
      <HelpPage v-else-if="tab.kind === 'help'" />
      <MachinePage v-else-if="tab.kind === 'machine'" />
      <!-- (a plugin's tab: its panel, below, has all of the place) -->
      <StartPage v-else-if="tab.kind === 'start'" :tab="tab" />
      <PluginPanel v-if="plugin" />
    </div>
    <LogPanel />
    <StatusBar />
    <div v-if="conn === 'failed'" class="fatal">
      <h2>{{ inBrowser() ? t("连不上 SpaceKnife") : t("后端没有启动") }}</h2>
      <p class="mono">{{ message }}</p>
    </div>
    <UpdateLeaving />
    <div v-if="toastText" class="toast" role="status">{{ toastText }}</div>
  </div>
  <WindowButtons />
  <Palette />
  <ContextMenu />
  <OpToast />
  <EdgeHints />
  <ExportDialog />
  <FullDiskAccessDialog />
  <PluginPointer />
  <PluginScanDialog />
  <PluginStageDialog />
  <PluginSwitchDialog />
  <PluginQuote />
  <UpdatePrompt />
  <BrowserLayer />
</template>
