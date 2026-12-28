<!-- What the user fills in for a plugin, on the plugins page (docs/plugins.md, section 7): the
     addresses it sends requests to, the keys they need, its own settings; and the requests that
     were sent. Typed here, in the program's own page: the plugin gets neither the addresses to
     change nor the keys to see. -->
<script setup lang="ts">
import { computed, reactive, ref, shallowRef } from "vue";

import ConfirmButton from "@/components/pages/ConfirmButton.vue";
import PluginKeys from "@/components/plugins/PluginKeys.vue";
import { fail } from "@/composables/useMaintenance";
import { fmtSize } from "@/lib/format";
import { t } from "@/lib/i18n";
import { keptText } from "@/lib/plugins";
import type { PluginEndpoint, PluginInfo, PluginKeys as Keys, PluginList, PluginLogLine, PluginRequest, PluginSecret, PluginSetting } from "@/protocol/generated";
import { call } from "@/state/actions";

/** `wanted`: the field the plugin asked for; `keys`: where keys are kept */
const props = defineProps<{ plugin: PluginInfo; busy: boolean; wanted?: string; keys?: Keys | null }>();
const emit = defineEmits<{ list: [PluginList] }>();

const url = reactive<Record<string, string>>(Object.fromEntries(props.plugin.endpoints.map((e) => [e.id, e.url])));
const key = reactive<Record<string, string>>({});
/** what an address needs before it is used: why it can't be, or the word that it is in the LAN */
const problem = reactive<Record<string, string>>({});
const askLan = ref("");

async function endpoint(e: PluginEndpoint, lan = false): Promise<void> {
  problem[e.id] = "";
  askLan.value = "";
  try {
    const r = await call("plugin.endpoint", { id: props.plugin.id, endpoint: e.id, url: url[e.id] ?? "", allowed: null, lan });
    problem[e.id] = r.problem;
    if (r.ask_lan) askLan.value = e.id;
    if (r.accepted) {
      emit("list", r.list);
      url[e.id] = r.list.plugins.find((p) => p.id === props.plugin.id)?.endpoints.find((x) => x.id === e.id)?.url ?? "";
    }
  } catch (err) {
    fail(err);
  }
}

const tick = (e: PluginEndpoint) => change(async () => (await call("plugin.endpoint", { id: props.plugin.id, endpoint: e.id, url: "", allowed: !e.allowed, lan: false })).list);

async function change(run: () => Promise<PluginList>): Promise<void> {
  try {
    emit("list", await run());
  } catch (err) {
    fail(err);
  }
}

async function secret(s: PluginSecret, value: string | null): Promise<void> {
  await change(() => call("plugin.secret", { id: props.plugin.id, secret: s.id, value }));
  key[s.id] = "";
}
const setting = (s: PluginSetting, value: unknown) => void change(() => call("plugin.setting", { id: props.plugin.id, key: s.key, value }));
function number(s: PluginSetting, e: Event): void {
  const n = Number((e.target as HTMLInputElement).value);
  if (Number.isFinite(n)) setting(s, Math.min(s.max ?? n, Math.max(s.min ?? n, n)));
}
const text = (e: Event) => (e.target as HTMLInputElement).value;

const where = (reach: string) => ({ loopback: t("在这台电脑上"), lan: t("在局域网里") })[reach] ?? "";
/** One that was typed before and isn't there any more: why, as far as that can be known. */
const goneText = (s: PluginSecret) => (s.kept === "memory" ? t("上次填的只留到程序退出，要重新填。") : t("这台电脑上还没有填：以前填过，现在那里没有了。"));
/** Nothing can be put into a file whose passphrase wasn't typed. */
const shut = computed(() => props.keys?.place === "sealed" && props.keys.locked);
/** Where a key goes: the host, not what the author calls it. */
function hostOf(id: string): string {
  const e = props.plugin.endpoints.find((x) => x.id === id);
  try {
    return new URL(e?.url ?? "").host;
  } catch {
    return t("你填的地址「{title}」", { title: e?.title ?? id });
  }
}

/** All keys to where the next one goes; what is there already stays. */
async function gather(): Promise<void> {
  try {
    emit("list", await call("plugin.keys", { place: props.keys!.place, passphrase: "" }));
  } catch (err) {
    fail(err);
  }
}

const requests = shallowRef<PluginRequest[] | null>(null);
const lines = shallowRef<PluginLogLine[] | null>(null);
async function show(what: "requests" | "lines"): Promise<void> {
  try {
    if (what === "requests") requests.value = requests.value ? null : (await call("plugin.requests", { id: props.plugin.id })).requests.slice().reverse();
    else lines.value = lines.value ? null : (await call("plugin.log", { id: props.plugin.id })).lines;
  } catch (err) {
    fail(err);
  }
}
const clock = (ms: number) => new Date(ms).toLocaleTimeString();
</script>

<template>
  <div class="plugin-fields">
    <div v-for="e in plugin.endpoints" :key="e.id" :class="['plugin-field', { wanted: wanted === e.id }]">
      <label :for="`pe-${plugin.id}-${e.id}`">{{ e.title }}<span v-if="wanted === e.id" class="set-badge warn">{{ t("插件「{name}」等你填", { name: plugin.name }) }}</span></label>
      <span v-if="e.fixed" class="plugin-input">
        <button :id="`pe-${plugin.id}-${e.id}`" :class="['switch', { on: e.allowed }]" role="switch" :aria-checked="e.allowed" :disabled="busy" :data-fill="e.id" @click="tick(e)"><span /></button>
        <span :class="['mono', 'small', { muted: !e.allowed }]">{{ e.url }}</span>
        <span v-if="!e.allowed" class="muted small">{{ t("没有勾上，插件到不了这里") }}</span>
      </span>
      <template v-else>
        <span class="plugin-input">
          <input :id="`pe-${plugin.id}-${e.id}`" v-model="url[e.id]" class="set-text-input" type="url" spellcheck="false" :placeholder="e.placeholder || 'https://'" :data-fill="e.id" @keydown.enter="endpoint(e)" />
          <button class="ghost small" :disabled="busy || url[e.id] === e.url" @click="endpoint(e)">{{ t("使用这个地址") }}</button>
          <button v-if="e.suggest && !e.url && !url[e.id]" class="ghost small" :disabled="busy" @click="((url[e.id] = e.suggest), endpoint(e))">{{ t("用 {url}", { url: e.suggest }) }}</button>
        </span>
        <span v-if="problem[e.id]" class="set-error">{{ problem[e.id] }}</span>
        <span v-else-if="askLan === e.id" class="plugin-ask" role="alert">
          {{ (url[e.id] ?? "").startsWith("http:") ? t("这个地址在局域网里，又没有加密：密钥和文件名会明文经过你的网络。") : t("这个地址在局域网里：插件能访问那台设备的这个地址。") }}
          <button class="ghost small" @click="endpoint(e, true)">{{ t("就用它") }}</button>
          <button class="ghost small" @click="askLan = ''">{{ t("取消") }}</button>
        </span>
        <span v-else-if="where(e.reach)" class="muted small">{{ where(e.reach) }}</span>
      </template>
    </div>
    <div v-for="s in plugin.secrets" :key="s.id" :class="['plugin-field', { wanted: wanted === s.id }]">
      <label :for="`ps-${plugin.id}-${s.id}`">{{ s.title }}<span v-if="wanted === s.id" class="set-badge warn">{{ t("插件「{name}」等你填", { name: plugin.name }) }}</span></label>
      <span class="plugin-input">
        <input
          :id="`ps-${plugin.id}-${s.id}`"
          v-model="key[s.id]"
          class="set-text-input"
          type="password"
          autocomplete="off"
          :placeholder="s.set ? t('已经填了，要换就输入新的') : ''"
          :data-fill="s.id"
          @keydown.enter="key[s.id] && !shut && secret(s, key[s.id]!)"
        />
        <button class="ghost small" :disabled="busy || !key[s.id] || shut" @click="secret(s, key[s.id]!)">{{ t("保存") }}</button>
        <ConfirmButton v-if="s.set" :label="t('忘掉…')" :ask="t('忘掉这个密钥？')" :disabled="busy" @yes="secret(s, '')" />
      </span>
      <span v-if="s.other_address" class="plugin-ask" role="alert">
        {{ t("地址换过了，这个密钥是给原来的地址填的，现在不会发出去。") }}
        <button class="ghost small" @click="secret(s, null)">{{ t("也发给新地址") }}</button>
      </span>
      <span v-else class="muted small">{{ t("插件「{name}」的密钥，只会发到 {host}，插件看不到它。", { name: plugin.name, host: hostOf(s.endpoint) }) }}</span>
      <span v-if="s.gone" class="set-note">{{ goneText(s) }}</span>
      <span v-else-if="s.set && keys && s.kept !== keys.place" class="set-note">
        {{ t("这个密钥现在存在{where}，和下面选的不一样。", { where: keptText(s.kept) }) }}
        <button class="ghost small" :disabled="busy || shut" @click="gather">{{ t("搬到{where}", { where: keptText(keys.place) }) }}</button>
      </span>
    </div>
    <PluginKeys v-if="keys && plugin.secrets.length" :keys="keys" :busy="busy" @list="emit('list', $event)" />
    <div v-for="s in plugin.settings" :key="s.key" class="plugin-field">
      <label :for="`pv-${plugin.id}-${s.key}`">{{ s.title }}</label>
      <button v-if="s.kind === 'switch'" :id="`pv-${plugin.id}-${s.key}`" :class="['switch', { on: s.value === true }]" role="switch" :aria-checked="s.value === true" :disabled="busy" @click="setting(s, s.value !== true)"><span /></button>
      <select v-else-if="s.kind === 'choice'" :id="`pv-${plugin.id}-${s.key}`" class="set-text-input" :value="String(s.value)" :disabled="busy" @change="setting(s, text($event))">
        <option v-for="o in s.options" :key="o.value" :value="o.value">{{ o.title }}</option>
      </select>
      <input v-else-if="s.kind === 'number'" :id="`pv-${plugin.id}-${s.key}`" class="set-text-input small" type="number" :min="s.min ?? undefined" :max="s.max ?? undefined" :value="Number(s.value)" :disabled="busy" @change="number(s, $event)" />
      <input v-else :id="`pv-${plugin.id}-${s.key}`" class="set-text-input" type="text" :value="String(s.value ?? '')" :disabled="busy" @change="setting(s, text($event))" />
      <span v-if="s.description" class="muted small">{{ s.description }}</span>
    </div>
    <div v-if="plugin.code" class="plugin-buttons">
      <button v-if="plugin.endpoints.length" class="ghost small" :aria-expanded="!!requests" @click="show('requests')">{{ t("联网记录") }}</button>
      <button class="ghost small" :aria-expanded="!!lines" @click="show('lines')">{{ t("插件的输出") }}</button>
    </div>
    <div v-if="requests" class="plugin-records">
      <p class="muted small">{{ t("这些是插件「{name}」自己发起的，不是 SpaceKnife 在联网", { name: plugin.name }) }}</p>
      <p v-if="!requests.length" class="muted small">{{ t("这次启动以后还没有联网") }}</p>
      <table v-else>
        <thead>
          <tr><th>{{ t("时间") }}</th><th>{{ t("去哪") }}</th><th>{{ t("结果") }}</th><th>{{ t("发出") }}</th><th>{{ t("收到") }}</th></tr>
        </thead>
        <tbody>
          <tr v-for="(r, i) in requests" :key="i">
            <td class="mono">{{ clock(r.at) }}</td>
            <td class="mono">{{ r.method }} {{ r.host }}/{{ r.path.replace(/^\//, "") }}</td>
            <td :title="r.error">{{ r.error ? (r.error === "cancelled" ? t("停掉了") : t("失败")) : r.status }}</td>
            <td class="mono">{{ fmtSize(r.sent) }}</td>
            <td class="mono">{{ fmtSize(r.received) }}</td>
          </tr>
        </tbody>
      </table>
      <p class="muted small">{{ t("只记去哪、多大、结果，不记内容。退出程序就清掉。") }}</p>
    </div>
    <pre v-if="lines" class="plugin-output mono">{{ lines.length ? lines.map((l) => `${clock(l.at)} ${l.level} ${l.text}`).join("\n") : t("还没有输出") }}</pre>
  </div>
</template>
