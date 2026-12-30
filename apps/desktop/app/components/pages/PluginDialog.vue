<!-- 「启用「…」？」 (docs/plugins.md, section 9): what a plugin can see, send and do, before it is
     installed. The lines are the backend's (made from the manifest); the plugin only gives its
     name and its reasons, shown as the author's words. -->
<script lang="ts">
export interface PluginConsent {
  permissions: Record<string, boolean>;
  /** the author's addresses, by the endpoint's id */
  addresses: Record<string, boolean>;
  hide_home: boolean;
  keep_data: boolean;
  /** the marks of the advisories shown here */
  seen: string[];
}
</script>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";

import PluginAdvisories from "@/components/plugins/PluginAdvisories.vue";
import { byLang, t } from "@/lib/i18n";
import { authorText, marksOf, placeText, sourceBadge } from "@/lib/plugins";
import type { PluginPlace, PluginPreview } from "@/protocol/generated";

const props = defineProps<{ preview: PluginPreview; allOff: boolean; /** what this computer lacks to keep a plugin in */ less?: string; busy?: boolean }>();
const emit = defineEmits<{ install: [PluginConsent]; version: [string]; close: [] }>();

const p = computed(() => props.preview.plugin);
const allowed = reactive<Record<string, boolean>>(Object.fromEntries(props.preview.plugin.permissions.map((x) => [x.name, x.allowed])));
const ticked = reactive<Record<string, boolean>>(Object.fromEntries(props.preview.plugin.endpoints.map((e) => [e.id, e.allowed])));
const hideHome = ref(props.preview.plugin.hide_home);
const keepData = ref(false);
const seesPaths = computed(() => p.value.permissions.some((x) => x.shows));
const refused = computed(() => props.preview.problems.length > 0);
/** another version of the installed one, by the same author as far as that can be known */
const update = computed(() => !!props.preview.replaces?.same_source && !props.preview.replaces.left);
const changes = computed(() => (props.preview.replaces?.same_source || props.preview.replaces?.ask_data ? props.preview.replaces.changes : []));
/** the version says nothing about whether these are the same files */
const same = computed(() => {
  const r = props.preview.replaces;
  if (!r || r.left || !r.same_version || !(r.same_source || r.ask_data)) return "";
  return r.same_files ? "files" : "version";
});
/** the version the user went back from: its data of then is only there, and gone after this */
const loses = computed(() => (p.value.code && props.preview.replaces?.loses) || "");
/** where it will be offered: for another version, only what is new */
const places = computed(() => p.value.places.filter((x) => (update.value || changes.value.length ? x.new : true)));
const goText = computed(() => {
  if (p.value.advisories.length) return update.value ? t("仍然更新") : t("仍然安装并启用");
  return update.value ? t("更新") : t("安装并启用");
});
const title = computed(() => {
  const name = p.value.name;
  if (refused.value) return t("不能安装「{name}」", { name });
  return update.value ? t("更新「{name}」？", { name }) : t("启用「{name}」？", { name });
});

// 「取消」 has the focus: Enter alone installs nothing
const cancel = ref<HTMLButtonElement | null>(null);
onMounted(() => cancel.value?.focus());

const list = (all: PluginPlace[]) => all.map(placeText).join(byLang("、", ", "));
const install = () => emit("install", { permissions: { ...allowed }, addresses: { ...ticked }, hide_home: hideHome.value, keep_data: keepData.value, seen: marksOf(p.value.advisories) });
</script>

<template>
  <div class="modal-back" role="presentation" @mousedown="emit('close')">
    <div class="modal plugin-dialog" role="dialog" aria-modal="true" aria-labelledby="plugin-title" @mousedown.stop @keydown.esc="emit('close')">
      <h3 id="plugin-title">{{ title }}</h3>
      <p class="muted small plugin-facts">
        {{ [p.version, authorText(p), p.id].filter(Boolean).join(" · ") }}
        <span :class="['set-badge', { warn: p.source.kind !== 'official' }]">{{ sourceBadge(p.source.kind) }}</span>
      </p>
      <div class="plugin-dialog-body">
        <PluginAdvisories v-if="p.advisories.length" :advisories="p.advisories" />
        <label v-if="preview.versions.length > 1" class="plugin-version">
          {{ t("版本") }}
          <select class="set-text-input" :value="p.version" :disabled="busy" @change="emit('version', ($event.target as HTMLSelectElement).value)">
            <option v-for="v in preview.versions" :key="v" :value="v">{{ v }}</option>
          </select>
        </label>
        <details v-if="preview.skipped.length" class="muted small">
          <summary>{{ t("跳过了 {n} 个更新的版本", { n: preview.skipped.length }) }}</summary>
          <div v-for="x in preview.skipped" :key="x">{{ x }}</div>
        </details>
        <ul v-if="refused" class="plugin-problems">
          <li v-for="x in preview.problems" :key="x">{{ x }}</li>
        </ul>
        <template v-else>
          <p v-if="loses" class="plugin-loses" role="note">
            {{ loses === p.version
              ? t("上次用 {version} 时存的数据还留着，这样装就没有了。想要那时的数据，先取消，点「退回 {version}…」。", { version: loses })
              : t("上次用 {version} 时存的数据会没有：以前的版本只留一份。想留着，先取消。", { version: loses }) }}
          </p>
          <p v-if="same === 'version'" class="plugin-notice"><strong>{{ t("版本号一样，内容不同：和装着的都是 {version}，文件却不一样。", { version: p.version }) }}</strong></p>
          <div v-if="update || changes.length" class="plugin-changes">
            <h4>{{ t("和装着的 {version} 有什么不同", { version: preview.replaces!.version }) }}</h4>
            <p v-if="p.permissions.some((x) => x.name === 'basket.stage') && !p.ask_basket" class="warn-text small">{{ t("你关掉了「往删除篮里放东西之前先问我」，更新以后照旧。") }}</p>
            <p v-if="changes.some((c) => c.more)" class="plugin-notice"><strong>{{ t("这一版要的比原来多，或者改了发到哪里：不同意就留在原来的版本。") }}</strong></p>
            <ul v-if="changes.length">
              <li v-for="(c, i) in changes" :key="i" :class="{ more: c.more }">{{ c.text }}</li>
            </ul>
            <p v-else-if="same === 'files'" class="plugin-notice">{{ t("和装着的一模一样。") }}</p>
            <p v-else class="plugin-notice">{{ p.code ? t("要的权限、联网地址和密钥都没有变，只是程序不同。") : t("内容没有变，只是版本号不同。") }}</p>
          </div>
          <p v-for="(n, i) in p.notices" :key="i" :class="['plugin-notice', n.kind]">
            {{ n.text }}<strong v-if="n.strong">{{ n.strong }}</strong>
          </p>
          <p v-if="less && p.code" class="plugin-notice"><strong>{{ t("这台电脑上少一层系统隔离") }}</strong> {{ less }}</p>
          <template v-if="p.permissions.length">
            <h4>{{ t("它要的权限，不想给的去掉") }}</h4>
            <label v-for="x in p.permissions" :key="x.name" class="plugin-permission">
              <input v-model="allowed[x.name]" type="checkbox" />
              <span>
                {{ x.title }}<span v-if="x.new" class="set-badge warn">{{ t("新增") }}</span>
                <span class="muted small">{{ x.what }}</span>
                <span class="muted small">{{ t("插件作者的说法：{why}", { why: x.why }) }}</span>
              </span>
            </label>
            <fieldset v-if="p.endpoints.length" class="plugin-addresses" :disabled="!allowed.net">
              <legend class="small">{{ t("联网只到勾上的地址，以后在插件页也能改") }}</legend>
              <label v-for="e in p.endpoints" :key="e.id" class="plugin-permission">
                <input v-model="ticked[e.id]" type="checkbox" />
                <span>
                  {{ e.title }}<span v-if="e.new" class="set-badge warn">{{ t("新增") }}</span>
                  <span class="muted small mono">{{ e.url }}</span>
                </span>
              </label>
            </fieldset>
          </template>
          <label v-if="seesPaths" class="plugin-permission">
            <input v-model="hideHome" type="checkbox" />
            <span>{{ t("把路径里的用户文件夹换成 ~ 再给它") }}</span>
          </label>
          <p v-if="places.length" class="plugin-notice source">{{ update ? t("这一版还会出现在：{places}。不想看见的，装好以后在插件页里去掉。", { places: list(places) }) : t("它会出现在：{places}。不想看见的，装好以后在插件页里去掉。", { places: list(places) }) }}</p>
          <p v-if="update" class="plugin-notice source">{{ t("现在这一版会留着，随时可以连同它的数据退回去。") }}</p>
          <template v-else-if="preview.replaces">
            <p class="plugin-notice source">
              <template v-if="preview.replaces.left">{{ t("上次卸载时留着它的数据（{version}，{source}）。", { version: preview.replaces.version, source: sourceBadge(preview.replaces.source.kind) }) }}</template>
              <template v-else>{{ t("会换掉已经装的 {version}（{source}）。", { version: preview.replaces.version, source: sourceBadge(preview.replaces.source.kind) }) }}</template>
              <template v-if="preview.replaces.left && preview.replaces.same_source">{{ t("会接着用。") }}</template>
              <template v-if="!preview.replaces.same_source && !preview.replaces.ask_data">{{ t("两个的来源不同，原来那个存的数据和密钥会删掉，不交给它。") }}</template>
            </p>
            <label v-if="preview.replaces.ask_data && p.code" class="plugin-permission">
              <input v-model="keepData" type="checkbox" />
              <span>
                {{ t("接着用原来的数据和密钥") }}
                <span class="muted small">{{ t("两个都是从文件装的，看不出是不是同一个作者。确定是同一个插件的新版本才勾；不勾就删掉") }}</span>
              </span>
            </label>
          </template>
          <p v-if="allOff" class="muted small">{{ t("会同时打开「使用插件」这个总开关，随时可以在这一页关掉。") }}</p>
        </template>
      </div>
      <div class="modal-buttons">
        <button ref="cancel" class="ghost" @click="emit('close')">{{ refused ? t("关闭") : t("取消") }}</button>
        <button v-if="!refused" class="primary" :disabled="busy" @click="install">{{ goText }}</button>
      </div>
    </div>
  </div>
</template>
