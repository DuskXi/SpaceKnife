<!-- 「类别粗细」 with its words: in the legend and above the class totals. The same setting as the
     cells in the toolbar (ClassCells). -->
<script setup lang="ts">
import { computed } from "vue";

import { classCounts, levelHint, levelName } from "@/lib/classLevels";
import { CLASS_LEVELS } from "@/lib/classTree";
import { t } from "@/lib/i18n";
import { classLevel, setClassLevel } from "@/state/classLevel";
import { useApp } from "@/state/store";

const level = useApp((s) => classLevel(s));
const counts = useApp((s) => classCounts(s.classTree));
const no = computed(() => CLASS_LEVELS.indexOf(level.value));
const onInput = (e: Event) => setClassLevel(CLASS_LEVELS[Number((e.target as HTMLInputElement).value)]!);
</script>

<template>
  <div class="class-slider">
    <input
      type="range"
      min="0"
      max="2"
      step="1"
      :value="no"
      :aria-label="t('类别粗细')"
      :aria-valuetext="`${levelName(level)} · ${levelHint(level, counts)}`"
      :style="{ '--at': no / 2 }"
      @input="onInput"
    />
    <div class="class-slider-names" aria-hidden="true">
      <span v-for="l in CLASS_LEVELS" :key="l" :class="{ on: l === level }" @click="setClassLevel(l)"><b>{{ levelName(l) }}</b> {{ levelHint(l, counts) }}</span>
    </div>
  </div>
</template>
