<!-- 「设置 › 高级」, below 「AI 助手（MCP）」: where an AI assistant connects (docs/mcp.md). The app's
     MCP server (whether it listens, its address; the configuration and token an assistant takes,
     a new token), and `spaceknife-cli mcp`, which an assistant starts itself. -->
<script setup lang="ts">
import { computed, onMounted, shallowRef, watch } from "vue";

import ConfirmButton from "@/components/pages/ConfirmButton.vue";
import SetRow from "@/components/pages/SetRow.vue";
import Icon from "@/components/ui/Icon.vue";
import { fail } from "@/composables/useMaintenance";
import { t } from "@/lib/i18n";
import type { McpStatus } from "@/protocol/generated";
import { call } from "@/state/actions";
import { setting, toast, useApp } from "@/state/store";

const status = shallowRef<McpStatus | null>(null);
const enabled = useApp((s) => setting(s, "advanced.mcp_enabled", false));
const port = useApp((s) => setting(s, "advanced.mcp_port", 47330));
const load = (): void => {
  void call("mcp.status", {})
    .then((r) => (status.value = r))
    .catch(() => undefined);
};
onMounted(load);
// the backend starts or stops the server as the settings change: ask again once it has
watch([enabled, port], () => setTimeout(load, 300));

const serverText = computed(() => {
  const s = status.value;
  if (!s) return "…";
  if (s.running) return t("正在 {url} 上等待 AI 助手连接", { url: s.url });
  if (s.enabled && s.error) return s.error;
  return t("打开上面的「MCP 服务器」后，AI 助手可以连到正在运行的 SpaceKnife");
});

async function token(regenerate = false): Promise<string | null> {
  try {
    return (await call("mcp.token", { regenerate })).token;
  } catch (err) {
    fail(err);
    return null;
  }
}

/** An MCP client's configuration for one server (the `mcpServers` form most of them read). */
const config = (server: Record<string, unknown>): string => JSON.stringify({ mcpServers: { spaceknife: server } }, null, 2);

async function copyServerConfig(): Promise<void> {
  const s = status.value;
  const tk = await token();
  if (!s || !tk) return;
  window.sk.shell.copyText(config({ type: "http", url: s.url, headers: { Authorization: `Bearer ${tk}` } }));
  toast(t("已复制，粘贴到 AI 助手的 MCP 配置里"));
}

async function copyToken(): Promise<void> {
  const tk = await token();
  if (!tk) return;
  window.sk.shell.copyText(tk);
  toast(t("令牌已复制"));
}

function copyCliConfig(): void {
  const s = status.value;
  if (!s?.cli) return;
  window.sk.shell.copyText(config({ command: s.cli, args: ["mcp"] }));
  toast(t("已复制，粘贴到 AI 助手的 MCP 配置里"));
}

async function regenerate(): Promise<void> {
  if (await token(true)) toast(t("已换成新令牌，用旧令牌的 AI 助手要换上新的"));
}
</script>

<template>
  <section class="set-group" :aria-label="t('AI 助手连接')">
    <div class="set-group-head">
      <h2>{{ t("AI 助手连接") }}</h2>
    </div>
    <div class="set-card">
      <SetRow :name="t('连到正在运行的 SpaceKnife')" :desc="serverText">
        <button class="ghost small" :disabled="!status?.running" @click="copyServerConfig"><Icon name="copy" :size="14" /> {{ t("复制配置") }}</button>
        <button class="ghost small" :disabled="!status?.running" @click="copyToken">{{ t("复制令牌") }}</button>
      </SetRow>
      <SetRow :name="t('更换令牌')" :desc="t('换了以后，用旧令牌的 AI 助手都连不上，要换上新的')">
        <ConfirmButton :label="t('更换令牌…')" :ask="t('用旧令牌的 AI 助手都要换上新的，确定？')" :disabled="!status?.enabled" @yes="regenerate" />
      </SetRow>
      <SetRow
        :name="t('由 AI 助手自己启动')"
        :desc="status?.cli ? t('AI 助手运行 {cli} mcp：不用开着 SpaceKnife，也不用打开上面的开关', { cli: status.cli }) : t('这份 SpaceKnife 旁边没有能一直用的 spaceknife-cli：AppImage 先用 --appimage-extract 解包，再让助手运行解出来的 squashfs-root/spaceknife-cli；macOS 上先把应用移到「应用程序」文件夹再打开')"
      >
        <button class="ghost small" :disabled="!status?.cli" @click="copyCliConfig"><Icon name="copy" :size="14" /> {{ t("复制配置") }}</button>
      </SetRow>
    </div>
  </section>
</template>
