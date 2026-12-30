<!-- In a picture's place when it can't be drawn: that it can't, why, and what can be done. Every
     visualization is drawn by WebGL2 (visual/glContext.ts), so this is said in one place for all of
     them. For what is lit over a picture (visual/markLayer.ts) it is a line at the foot of it. -->
<script setup lang="ts">
import { computed } from "vue";

import { t } from "@/lib/i18n";
import type { Trouble } from "@/visual/glContext";

const props = defineProps<{ what: "picture" | "marks"; how: Trouble; detail: string; tried: boolean }>();
const emit = defineEmits<{ again: [] }>();

const why = computed(
  () =>
    ({
      none: t("图是用显卡画的（WebGL 2），程序在这台电脑上没有拿到。常见的原因是显卡驱动没有装好或者太旧，或者是在虚拟机、远程桌面里。"),
      lost: t("显卡的画面断了，等了几秒没有恢复。常见的原因是显卡驱动重启过，或者显存不够用。"),
      broken: t("显卡驱动不接受画这种图的程序。"),
    })[props.how],
);
const help = computed(() => {
  const driver = t("装好或更新显卡驱动，再重新打开 SpaceKnife");
  return {
    none: [driver, t("在虚拟机里的话，到它的设置里打开 3D 加速")],
    lost: [t("关掉别的占用显卡的程序，再试一次"), t("还是不行就重新打开 SpaceKnife")],
    broken: [t("换一种图：别的图也许画得出来"), driver],
  }[props.how];
});
</script>

<template>
  <!-- (the host's own pointer handling isn't meant for this) -->
  <div v-if="what === 'marks'" class="no-marks" role="status" @mousemove.stop @click.stop @dblclick.stop @contextmenu.stop @pointerdown.stop>
    <span>{{ t("指着的地方在图上亮不出来：画它要用的显卡画面（WebGL 2）没有拿到。图照常能用。") }}</span>
    <button class="ghost small" @click="emit('again')">{{ t("再试一次") }}</button>
  </div>
  <div v-else class="no-picture" role="alert" @mousemove.stop @click.stop @dblclick.stop @contextmenu.stop @pointerdown.stop>
    <div class="no-picture-text">
      <h2>{{ t("这里画不出图") }}</h2>
      <p>{{ why }}</p>
      <p>{{ t("可以这样做：") }}</p>
      <ul>
        <li v-for="line in help" :key="line">{{ line }}</li>
      </ul>
      <p>{{ t("没有图，别的照常能用：详情面板里最大的文件和类别、过滤出来的清单、命令面板和删除篮。") }}</p>
      <div class="no-picture-again">
        <button class="ghost small" @click="emit('again')">{{ t("再试一次") }}</button>
        <span v-if="tried">{{ t("又试了一次，还是画不出来") }}</span>
      </div>
      <p v-if="detail" class="no-picture-detail">{{ t("系统给的原因：{why}", { why: detail }) }}</p>
    </div>
  </div>
</template>
