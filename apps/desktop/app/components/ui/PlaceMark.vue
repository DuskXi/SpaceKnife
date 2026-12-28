<!-- The mark of what is not (only) on this computer (lib/places.ts): icon and text in its tone.
     `bare`: the text alone, next to an icon block that shows the same icon. -->
<script setup lang="ts">
import Icon from "@/components/ui/Icon.vue";
import type { PlaceMark } from "@/lib/places";

withDefaults(defineProps<{ mark: PlaceMark; bare?: boolean; size?: number }>(), { bare: false, size: 13 });
</script>

<template>
  <span :class="['place', mark.tone]" :title="mark.title">
    <Icon v-if="!bare" :name="mark.icon" :size="size" />
    <span class="place-text">{{ mark.text }}</span>
  </span>
</template>
