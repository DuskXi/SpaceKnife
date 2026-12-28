<!-- Where the open plugin's page is, for the user to choose (docs/plugins.md, section 5.3): of the
     places its author made it for. The same as dragging its title (PluginPlacer.vue). -->
<script setup lang="ts">
import { ref } from "vue";

import Icon from "@/components/ui/Icon.vue";
import { useAway } from "@/composables/useAway";
import { t } from "@/lib/i18n";
import { whereText } from "@/lib/plugins";
import { movePlugin, type Where } from "@/state/plugins";
import { useApp } from "@/state/store";

const plugin = useApp((s) => s.plugin);
const menu = ref(false);
useAway(menu, ".plugin-where");
const go = (at: Where): void => {
  menu.value = false;
  movePlugin(at);
};
</script>

<template>
  <div v-if="plugin && plugin.opens.length > 1" class="menu-anchor plugin-where">
    <button class="icon-btn small" :aria-label="t('放在哪')" :title="t('放在哪（也可以拖标题栏）')" aria-haspopup="menu" :aria-expanded="menu" @click="menu = !menu"><Icon name="split" /></button>
    <div v-if="menu" class="menu" role="menu">
      <button v-for="at in plugin.opens" :key="at" role="menuitemradio" :aria-checked="plugin.at === at" class="menu-item" @click="go(at)">
        <span class="menu-check"><Icon v-if="plugin.at === at" name="check" :size="12" /></span>
        {{ whereText(at) }}
      </button>
    </div>
  </div>
</template>
