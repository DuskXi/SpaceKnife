<!-- What the window says between the end of the backend and its own, when an update closes SpaceKnife
     (state/updating.ts): that the new version is on its way and what comes next, in the place where
     a backend that failed says so (AppShell.vue); after a minute, that it did not start in time. The
     title bar stays free, so the window can be closed. -->
<script setup lang="ts">
import { computed } from "vue";

import Icon from "@/components/ui/Icon.vue";
import { leavingText } from "@/lib/updateCard";
import { useApp } from "@/state/store";

const updating = useApp((s) => s.updating);
const kind = useApp((s) => s.update?.install_kind ?? "unknown");
const says = computed(() => (updating.value?.leaving ? leavingText(kind.value, updating.value.step, updating.value.late) : null));
</script>

<template>
  <div v-if="says" :class="['fatal', 'leaving', { late: updating!.late }]" :role="updating!.late ? 'alert' : 'status'">
    <Icon :name="updating!.late ? 'warning' : 'up'" :size="28" />
    <h2>{{ says.title }}</h2>
    <p>{{ says.text }}</p>
    <div v-if="!updating!.late" class="uc-bar indeterminate" aria-hidden="true"><span /></div>
  </div>
</template>
