<script setup lang="ts">
import type { Context, Item } from "@spaceknife/plugin";
import { computed, onScopeDispose, ref, shallowRef, watch } from "vue";
import { largest, problem, share } from "./largest";
import { texts } from "./texts";

// comes at once, and again whenever the user goes to another folder, or changes the theme or language
const context = shallowRef<Context>();
onScopeDispose(sk.on("context", (c) => (context.value = c)));

const t = computed(() => texts(context.value?.language));
const scan = computed(() => context.value?.scan);
const items = shallowRef<Item[]>();
const wrong = ref<"denied" | "failed">();

watch([() => scan.value?.scan_id, () => scan.value?.folder], async (_new, _old, onCleanup) => {
  const stop = new AbortController();
  onCleanup(() => stop.abort()); // the user has gone on: nobody waits for this answer any more
  items.value = wrong.value = undefined;
  if (!scan.value) return;
  try {
    items.value = await largest(scan.value, stop.signal);
  } catch (error) {
    if (!stop.signal.aborted) wrong.value = problem(error);
  }
});

const reveal = (item: Item) => sk.view.reveal({ scan_id: scan.value!.scan_id, path: item.path });
</script>

<template>
  <p v-if="wrong" class="sk-note sk-warning">{{ t[wrong] }}</p>
  <p v-else-if="context && !scan" class="sk-empty">{{ t.none }}</p>
  <p v-else-if="items && !items.length" class="sk-empty">{{ t.empty }}</p>
  <button v-for="item in items" :key="item.path" class="item" @click="reveal(item)">
    <span><b>{{ item.name }}</b> {{ item.size_on_disk_text }}</span>
    <i class="sk-bar" :style="{ '--sk-value': share(item, items!), '--sk-color': 'var(--sk-chart-1)' }"></i>
  </button>
</template>
