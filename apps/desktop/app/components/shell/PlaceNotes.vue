<!-- What deleting these items does beyond this computer's disk (lib/placeNotes.ts), each fact once;
     nothing for ordinary items. For the basket's drawer (`short`), its confirmation, and whatever else asks
     about a deletion. -->
<script setup lang="ts">
import { computed } from "vue";

import Icon from "@/components/ui/Icon.vue";
import { deleteNotes, shortNotes } from "@/lib/placeNotes";
import type { BasketItem } from "@/protocol/generated";

type Item = Pick<BasketItem, "alloc" | "files" | "kind" | "place"> & Partial<Pick<BasketItem, "hidden">>;
const props = defineProps<{ items: readonly Item[]; short?: boolean }>();
const notes = computed(() => (props.short ? shortNotes(props.items) : deleteNotes(props.items)));
</script>

<template>
  <ul v-if="notes.length" class="place-notes">
    <li v-for="n in notes" :key="n.text">
      <span :class="['place', n.tone]"><Icon :name="n.icon" :size="14" /></span>
      <span>{{ n.text }}</span>
    </li>
  </ul>
</template>
