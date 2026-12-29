<!-- What a folder is, by the rules that know places (UI-VZ-37): its name in the light's colours, what
     it was known by, and that this says nothing about deleting it. One only named like that place has
     no light: 「像是 …」. -->
<script setup lang="ts">
import { t } from "@/lib/i18n";
import type { KnownPlace } from "@/protocol/generated";

defineProps<{ place: KnownPlace }>();
</script>

<template>
  <div :class="['known', { like: place.sure === 'name_only' }]">
    <b>{{ place.sure === "name_only" ? t("像是 {name}", { name: place.name }) : place.name }}{{ place.note ? ` · ${place.note}` : "" }}</b>
    <small v-for="(w, i) in place.why.slice(0, 3)" :key="i">{{ w }}</small>
    <small>{{ t("只说明这是什么，不表示可以删") }}</small>
  </div>
</template>
