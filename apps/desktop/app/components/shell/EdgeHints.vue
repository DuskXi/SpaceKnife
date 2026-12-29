<!-- The pointer is on a block of the picture and the row that stands for it is out of sight in its list
     (state/under.ts): the list's edge says which way it is, and what it is called. The list stays where
     it is; nothing here takes the pointer. -->
<script setup lang="ts">
import Icon from "@/components/ui/Icon.vue";
import { edges } from "@/state/under";
</script>

<template>
  <div v-for="(e, i) in edges" :key="i" class="edge-hint" aria-hidden="true" :style="{ left: `${e.box.left + e.box.width / 2}px`, top: `${e.up ? e.box.top + 6 : e.box.bottom - 6}px`, maxWidth: `${e.box.width - 24}px`, '--up': e.up ? '0' : '-100%' }">
    <Icon name="chevronDown" :size="12" :class="{ over: e.up }" />
    <span v-if="e.color" class="swatch" :style="{ background: e.color }" />
    <span class="edge-name">{{ e.name }}</span>
  </div>
</template>
