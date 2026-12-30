<!-- Minimize, maximize and close (Windows, Linux; macOS has its own, a browser needs none). They lie in
     the title bar's corner and are no part of it: with a dialog open the window's page is dimmed, covered
     and inert, and the window can still be closed, as under a title bar of the system's. A press on them
     leaves the focus where it is, in the dialog. -->
<script setup lang="ts">
import { onScopeDispose, ref } from "vue";

import Icon from "@/components/ui/Icon.vue";
import { t } from "@/lib/i18n";

const sk = window.sk;
const shown = sk.host === "app" && sk.platform !== "darwin";
const maximized = ref(false);
void sk.window.isMaximized().then((m) => (maximized.value = m));
onScopeDispose(sk.window.onMaximized((m) => (maximized.value = m)));
</script>

<template>
  <div v-if="shown" class="window-btns" @mousedown.prevent>
    <button :aria-label="t('最小化')" :title="t('最小化')" @click="sk.window.minimize()">
      <Icon name="windowMinimize" :stroke-width="1.25" />
    </button>
    <button :aria-label="maximized ? t('还原') : t('最大化')" :title="maximized ? t('还原') : t('最大化')" @click="sk.window.toggleMaximize()">
      <Icon name="windowMaximize" :stroke-width="1.25" />
    </button>
    <button class="close" :aria-label="t('关闭')" :title="t('关闭')" @click="sk.window.close()">
      <Icon name="windowClose" :stroke-width="1.25" />
    </button>
  </div>
</template>
