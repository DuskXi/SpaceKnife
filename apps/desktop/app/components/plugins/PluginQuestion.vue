<!-- The frame of what the program asks before a plugin may do something (docs/plugins.md, sections
     5.1 and 5.4): the words in it are the program's; the user may have been typing to the plugin or
     clicking in it, so no button has the keyboard, and a yes is only taken once they have seen it and
     stopped for half a second: not while the plugin's page still lies over it, nor from somebody who
     goes on clicking. -->
<script setup lang="ts">
import { onScopeDispose, ref, watch } from "vue";

import Icon from "@/components/ui/Icon.vue";
import { keysForQuestion } from "@/state/pluginShow";
import { useApp } from "@/state/store";

const props = defineProps<{ request: number; title: string; yes: string; no: string }>();
const emit = defineEmits<{ answer: [boolean] }>();
const NOT_YET = 500;

const name = useApp((s) => s.plugin?.name ?? "");
const box = ref<HTMLElement | null>(null);
const ready = ref(false);
const under = useApp((s) => s.pluginOnTop);
let timer = 0;
function wait(): void {
  ready.value = false;
  clearTimeout(timer);
  if (box.value && !under.value) timer = window.setTimeout(() => (ready.value = true), NOT_YET);
}
watch(
  [() => props.request, box],
  ([, e]) => {
    wait();
    if (!e) return;
    keysForQuestion(); // Esc is for the dialog
    e.focus();
  },
  { flush: "post" },
);
watch(under, wait);
// (a press that comes when it is ready is the yes itself)
const press = (): void => void (ready.value || wait());
for (const e of ["pointerdown", "keydown"]) window.addEventListener(e, press, true);
onScopeDispose(() => {
  clearTimeout(timer);
  for (const e of ["pointerdown", "keydown"]) window.removeEventListener(e, press, true);
});
</script>

<template>
  <div class="modal-back" role="presentation">
    <div ref="box" class="modal plugin-question" role="dialog" aria-modal="true" aria-labelledby="plugin-question" :data-plugin="name" tabindex="-1" @keydown.esc.stop="emit('answer', false)">
      <h3 id="plugin-question"><Icon name="plugin" :size="16" /> {{ title }}</h3>
      <div class="plugin-question-body"><slot /></div>
      <div class="modal-buttons">
        <button class="ghost" @click="emit('answer', false)">{{ no }}</button>
        <button class="primary" :disabled="!ready" @click="emit('answer', true)">{{ yes }}</button>
      </div>
    </div>
  </div>
</template>
