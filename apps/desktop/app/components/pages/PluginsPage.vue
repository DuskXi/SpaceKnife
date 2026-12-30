<!-- 「设置 › 插件」, below the switch over all plugins (docs/plugins.md): the official plugins, always,
     whether anything could be fetched or not; what is installed, each with its switches and the newer
     version there is; and installing one from a file, a folder or a repository. What a plugin may do is said by the
     backend in the program's words; the plugin's own words are marked as such. -->
<script setup lang="ts">
import { computed, nextTick, onMounted, onScopeDispose, ref, shallowRef, watch } from "vue";

import ConfirmButton from "@/components/pages/ConfirmButton.vue";
import PluginDialog, { type PluginConsent } from "@/components/pages/PluginDialog.vue";
import SetRow from "@/components/pages/SetRow.vue";
import PluginAdvisories from "@/components/plugins/PluginAdvisories.vue";
import PluginFields from "@/components/plugins/PluginFields.vue";
import PluginIcon from "@/components/plugins/PluginIcon.vue";
import Icon from "@/components/ui/Icon.vue";
import { fail } from "@/composables/useMaintenance";
import { fmtAgo, fmtDuration, fmtSize } from "@/lib/format";
import { t } from "@/lib/i18n";
import { authorText, marksOf, placeText, repositoryOf, sourceBadge, unread, works } from "@/lib/plugins";
import { fmtWhen } from "@/lib/volumes";
import type { PluginInfo, PluginList, PluginOffer, PluginPlace, PluginPreview } from "@/protocol/generated";
import { call, cancellable, onPluginsChanged, updateSettings } from "@/state/actions";
import { canShowPlugins, choosePlugin } from "@/state/plugins";
import { set, toast, useApp } from "@/state/store";

const list = shallowRef<PluginList | null>(null);
const preview = shallowRef<PluginPreview | null>(null);
const open = ref(new Set<string>());
const busy = ref(false);

const load = (): void => {
  void call("plugin.list", {})
    .then((r) => (list.value = r))
    .catch(() => undefined);
};
onMounted(() => {
  load();
  window.sk.plugins?.prepare();
});
// a plugin asked for an address or a key: the settings are at its fields, with the one it needs
// marked. The cursor stays where it is: the user may be about to paste another plugin's key
const wanted = ref<{ plugin: string; field: string } | null>(null);
const fill = useApp((s) => s.pluginFill);
watch(
  [fill, list],
  async () => {
    const f = fill.value;
    if (!f || !list.value?.plugins.some((p) => p.id === f.plugin)) return;
    set({ pluginFill: null });
    open.value = new Set([...open.value, f.plugin]);
    wanted.value = f;
    await nextTick();
    document.querySelector<HTMLElement>(`[data-plugin="${CSS.escape(f.plugin)}"] [data-fill="${CSS.escape(f.field)}"]`)?.scrollIntoView?.({ block: "center" });
  },
  { immediate: true },
);
onScopeDispose(onPluginsChanged(load));
// (the backend says it all in the interface language, the plugins' own words too)
watch(useApp((s) => s.lang), load);

const plugins = computed(() => list.value?.plugins ?? []);

/** Runs a change; a refusal is said, and the list read again (a switch goes back to where it was). */
async function change(run: () => Promise<PluginList>): Promise<boolean> {
  busy.value = true;
  try {
    list.value = await run();
    return true;
  } catch (err) {
    fail(err);
    load();
    return false;
  } finally {
    busy.value = false;
  }
}

interface Look {
  path?: string;
  id?: string;
  repository?: string;
  /** the id of one in SpaceKnife's catalogs */
  catalog?: string;
  version?: string;
}
/** what is being fetched (`id`: which plugin, where that is known), and how to give it up */
const fetching = shallowRef<{ cancel: () => void; id: string } | null>(null);
const repository = ref("");
/** why nothing came of the repository: stays there, it can be a line for every version */
const nothing = ref("");
/** the same for a look at a newer version of an installed one */
const noUpdate = shallowRef<{ id: string; why: string } | null>(null);

async function look(p: Look, update?: PluginInfo): Promise<void> {
  const { promise, cancel } = cancellable("plugin.inspect", { path: p.path ?? "", id: p.id ?? "", repository: p.repository ?? "", catalog: p.catalog ?? "", version: p.version ?? "" });
  const mine = { cancel, id: update?.id ?? p.catalog ?? "" };
  if (p.repository || p.catalog) fetching.value = mine;
  nothing.value = "";
  noUpdate.value = null;
  try {
    const found = await promise; // null: given up
    // the newest that runs here can be the one there is
    const same = !!found && !!update && found.plugin.version === update.version && found.plugin.source.commit === update.source.commit;
    if (same) noUpdate.value = { id: update!.id, why: [t("没有能在这里用的新版本"), ...found!.skipped].join("\n") };
    else if (found) preview.value = found;
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    if (preview.value) fail(err);
    else if (update || p.catalog) noUpdate.value = { id: update?.id ?? p.catalog!, why };
    else if (p.repository) nothing.value = why;
    else fail(err);
  } finally {
    if (fetching.value === mine) fetching.value = null;
  }
}
onScopeDispose(() => fetching.value?.cancel());

/** Another version of the plugin that is being looked at. */
function lookAt(version: string): void {
  const p = preview.value?.plugin;
  if (p?.source.kind === "repository") void look({ repository: repositoryOf(p.source), version });
  else if (p) void look({ catalog: p.id, version });
}

/** Where an installed one, or another version of it, is fetched from. */
const from = (p: PluginInfo): Look => (p.source.kind === "repository" ? { repository: repositoryOf(p.source) } : { catalog: p.id });

// ------------------------------------------------------------------ what SpaceKnife offers and advises

const checking = ref(false);
const catalog = computed(() => list.value?.catalog ?? null);
const offers = computed(() => {
  const all = catalog.value?.offers ?? [];
  return { official: all.filter((o) => !o.listed), listed: all.filter((o) => o.listed) };
});
const updateCheck = useApp((s) => s.settings?.values["general.update_check"] !== false);
/** Fetched when this page is opened and it is time for it, or when the user says so. */
async function fetchCatalog(force: boolean): Promise<void> {
  checking.value = true;
  try {
    list.value = await call("plugin.catalog", { force });
  } catch (err) {
    if (force) fail(err);
  } finally {
    checking.value = false;
  }
}
let asked = false;
watch(catalog, (c) => {
  if (!c?.due || asked) return;
  asked = true;
  void fetchCatalog(false);
});

const advisoriesText = computed(() => {
  const c = catalog.value;
  if (!c) return "";
  const out = [c.advisories_at ? t("{ago}取到的，是 {date} 的那一份。", { ago: fmtAgo(c.advisories_at), date: c.advisories_made.slice(0, 10) }) : c.nowhere ? t("两处都没有找到。") : t("还没有取到过。")];
  if (!updateCheck.value) out.push(t("「检查更新」关着，不会自己去取。"));
  return out.join("");
});

const seen = (p: PluginInfo) => change(() => call("plugin.seen", { id: p.id, marks: marksOf(p.advisories) }));
/** the one the user is switching on while there is something they have not read yet */
const switching = ref("");
async function enableAnyway(p: PluginInfo): Promise<void> {
  switching.value = "";
  if (await seen(p)) enable(p, true);
}

// ------------------------------------------------------------------ newer versions

const canUpdate = computed(() => plugins.value.some((p) => p.source.kind !== "file"));
async function checkUpdates(): Promise<void> {
  checking.value = true; // (not `busy`: a host that doesn't answer takes a while)
  try {
    list.value = await call("plugin.updates", {});
  } catch (err) {
    fail(err);
  } finally {
    checking.value = false;
  }
}

/** What the last look at its repository found that is worth a line. */
function news(p: PluginInfo): string[] {
  const u = p.update;
  const out: string[] = [];
  if (u?.version) out.push(t("有新版本 {version}", { version: u.version }));
  else if (u?.commits) out.push(t("仓库里有更新的内容"));
  // (one that was switched off for it says so itself)
  if (u?.retagged && !p.problem) out.push(t("作者改动了已经发布的版本 {version}：现在的内容和装着的不一样", { version: p.version }));
  return out;
}

/** The newer version; or, where the author changed the installed one, that. */
function lookAtNews(p: PluginInfo): void {
  const u = p.update;
  const version = u?.retagged && !u.version ? p.version : "";
  void look({ ...from(p), version }, p);
}

/** the one the user is about to go back with: what is known of that version is said first */
const goingBack = ref("");
function rollback(p: PluginInfo): void {
  goingBack.value = "";
  void change(() => call("plugin.rollback", { id: p.id }));
}

async function pickFile(): Promise<void> {
  const path = await window.sk.dialog.openFile({ title: t("选择插件"), filters: [{ name: t("SpaceKnife 插件"), extensions: ["skplugin", "zip"] }] });
  if (path) await look({ path });
}

async function pickFolder(): Promise<void> {
  const [path] = await window.sk.dialog.openFolders(t("选择插件的文件夹"));
  if (path) await look({ path });
}

async function install(consent: PluginConsent): Promise<void> {
  const p = preview.value;
  if (!p) return;
  if (!(await change(() => call("plugin.install", { preview_id: p.preview_id, ...consent })))) return;
  preview.value = null;
  if (!list.value?.enabled) await updateSettings({ "plugins.enabled": true });
  const update = p.replaces?.same_source && !p.replaces.left;
  const { name, version, id } = p.plugin;
  // the first time, where to find it from now on
  const icon = !update && canShowPlugins() && !!list.value?.plugins.find((x) => x.id === id)?.places.some((x) => x.place === "title" && x.shown);
  if (icon) set({ pluginNew: id });
  toast(update ? t("「{name}」换成了 {version}", { name, version }) : icon ? t("已启用插件「{name}」，点窗口右上角它的图标打开", { name }) : t("已启用插件「{name}」", { name }), icon ? 10_000 : undefined);
}

/** One whose files are not the ones agreed to: as they are now, or (from the catalogs) as they were. */
function lookAtChanged(p: PluginInfo): void {
  if (p.source.kind === "official" || p.source.kind === "listed") void look({ catalog: p.id, version: p.version });
  else void look({ id: p.id });
}

function toggleOn(p: PluginInfo): void {
  // what is known against it first; they can go on from there
  if (!works(p) && p.state === "good" && unread(p.advisories).length) switching.value = p.id;
  else enable(p, !works(p));
}

function enable(p: PluginInfo, enabled: boolean): void {
  // files that are not the ones agreed to: look at them first
  if (enabled && p.state === "changed") lookAtChanged(p);
  else void change(() => call("plugin.enable", { id: p.id, enabled }));
}

const allow = (p: PluginInfo, permission: string, allowed: boolean) => void change(() => call("plugin.permission", { id: p.id, permission, allowed }));
const askBasket = (p: PluginInfo, ask: boolean) => void change(() => call("plugin.ask_basket", { id: p.id, ask }));
const showIn = (p: PluginInfo, x: PluginPlace) => void change(() => call("plugin.place", { id: p.id, place: x.place, shown: !x.shown }));
/** Before the one above it, or after the one below, in all places. */
function move(p: PluginInfo, step: 1 | -1): void {
  const ids = plugins.value.map((x) => x.id);
  const at = ids.indexOf(p.id);
  [ids[at], ids[at + step]] = [ids[at + step]!, ids[at]!];
  void change(() => call("plugin.order", { ids }));
}
const hideHome = (p: PluginInfo, hide_home: boolean) => void change(() => call("plugin.hide_home", { id: p.id, hide_home }));
/** For whoever writes one: it runs from the folder they build into (docs/plugins.md, section 8.9). */
const synced = ref<{ id: string; folder: string; by: string } | null>(null);
async function follow(id: string, folder: string, sure = false): Promise<void> {
  synced.value = null;
  await change(async () => {
    const r = await call("plugin.follow", { id, folder, sure });
    if (r.synced_by) synced.value = { id, folder, by: r.synced_by };
    return r.list;
  });
}
async function pickFollowed(p: PluginInfo): Promise<void> {
  const [folder] = await window.sk.dialog.openFolders(t("选择插件打包出来的文件夹"));
  if (folder) await follow(p.id, folder);
}
const uninstall = (p: { id: string }, keep_data: boolean) => void change(() => call("plugin.uninstall", { id: p.id, keep_data }));

function toggle(id: string): void {
  const s = new Set(open.value);
  if (!s.delete(id)) {
    s.add(id);
    load(); // what it has cost by now
  }
  open.value = s;
}

/** The installed one that an offer is about. */
const mine = (o: PluginOffer): PluginInfo | undefined => (o.installed ? plugins.value.find((p) => p.id === o.id) : undefined);
/** The version that there is of it now, when that isn't the installed one. */
const newerOf = (o: PluginOffer): string => (o.installed && mine(o)?.update?.version) || "";

/** Why nothing, or not everything, can be had from the official plugins now; "" for no reason. */
const stateOf = computed(() => {
  const c = catalog.value;
  if (!c || checking.value) return "";
  if (c.nowhere) return t("两处都没有找到官方插件的名单。下面是这份程序自带的，取到以后才能装");
  if (list.value?.no_code && offers.value.official.some((o) => o.code)) return list.value.no_code;
  if (c.problem) return t("没有取到：{why}", { why: c.problem });
  if (!c.catalog_at) return updateCheck.value ? t("还没有取到。下面是这份程序自带的名单，取到以后才能装") : t("「检查更新」关着，不会自己去取。下面是这份程序自带的名单，点「现在取」以后才能装");
  if (c.old) return t("超过 14 天没有取到新的，可能漏掉了什么");
  return "";
});

/** What this computer lacks to keep a plugin's page in; "" for nothing. */
const less = computed(() => (list.value?.no_sandbox ? t("系统的沙箱在这里用不了。插件的页面仍然碰不到网络和你的文件，少的是网页组件自己有漏洞时的最后一层。用不用带代码的插件由你决定") : ""));
const sideKeys = computed(() => !!list.value?.keys || !!less.value || !!list.value?.no_code || !!catalog.value);
const seesPaths = (p: PluginInfo) => p.permissions.some((x) => x.shows);
const changeText = (c: string) => (({ added: t("多了"), removed: t("少了"), changed: t("改了") }) as Record<string, string>)[c] ?? c;
</script>

<template>
  <section v-if="catalog" class="set-group plugins-official" :aria-label="t('官方插件')">
    <div class="set-group-head">
      <h2>{{ t("官方插件") }}</h2>
      <span v-if="checking" class="muted small" role="status">{{ t("正在取…") }}</span>
      <span v-else-if="catalog.catalog_at" class="muted small">{{ t("{ago}取到的", { ago: fmtAgo(catalog.catalog_at) }) }}</span>
      <button class="ghost small" :disabled="busy || checking" @click="fetchCatalog(true)">{{ catalog.catalog_at ? t("重新取") : t("现在取") }}</button>
    </div>
    <div v-if="catalog.tryout" class="settings-banner warn">{{ t("试用版：官方插件来自 {folder}，用的是谁都有的测试钥匙，只用来试装", { folder: catalog.tryout }) }}</div>
    <p v-if="stateOf" class="plugins-state small" role="status">{{ stateOf }}</p>
    <div v-if="offers.official.length" class="plugins-offers">
      <article v-for="o in offers.official" :key="o.id" class="set-card plugin-offered" :data-offer="o.id">
        <div class="plugin-offered-head">
          <PluginIcon :icon="o.icon" :size="28" />
          <div class="set-text">
            <div class="set-name">
              {{ o.name }}
              <span v-if="o.version || o.installed" class="muted small mono">{{ o.installed || o.version }}</span>
            </div>
            <span v-if="o.size && !o.installed" class="muted small">{{ t("下载 {size}", { size: fmtSize(o.size) }) }}</span>
            <span v-else-if="o.installed" class="muted small">{{ newerOf(o) ? t("已安装，有新版本 {version}", { version: newerOf(o) }) : t("已安装") }}</span>
          </div>
          <template v-if="fetching?.id === o.id">
            <span class="muted small" role="status">{{ t("正在取…") }}</span>
            <button class="ghost small" @click="fetching.cancel()">{{ t("取消") }}</button>
          </template>
          <button v-else-if="newerOf(o)" class="ghost small" :disabled="busy || !!fetching" @click="look({ catalog: o.id }, mine(o))">{{ t("看看有什么不同…") }}</button>
          <button v-else-if="mine(o)?.code && canShowPlugins()" class="ghost small" :disabled="!list?.enabled || !works(mine(o)!)" @click="choosePlugin(mine(o)!)">{{ t("打开") }}</button>
          <button v-else-if="!o.installed" class="primary small" :disabled="busy || !!fetching || !o.version || (o.code && !!list?.no_code)" @click="look({ catalog: o.id })">{{ t("安装…") }}</button>
        </div>
        <p class="set-desc">{{ o.description }}</p>
        <p v-if="o.permissions.length" class="muted small plugin-asks">{{ t("会问你要的权限：{list}", { list: o.permissions.join(" · ") }) }}</p>
        <p v-if="!o.installed && o.problem" class="set-note">{{ o.problem }}</p>
        <p v-if="noUpdate?.id === o.id" class="set-error plugin-nothing" role="alert">{{ noUpdate.why }}</p>
      </article>
    </div>
    <div v-else class="set-card"><div class="set-row"><span class="muted small">{{ t("这份程序里没有官方插件的名单") }}</span></div></div>
  </section>
  <div class="plugins-body">
    <section class="set-group" :aria-label="t('已安装的插件')">
      <div class="set-group-head">
        <h2>{{ t("已安装的插件") }}</h2>
        <span v-if="list && !list.enabled && plugins.length" class="muted small">{{ t("总开关关着，现在都不起作用") }}</span>
        <span v-if="canUpdate" class="plugin-check">
          <span v-if="list?.checked_at && !checking" class="muted small">{{ t("{ago}查过新版本", { ago: fmtAgo(list.checked_at) }) }}</span>
          <button class="ghost small" :disabled="busy || checking" @click="checkUpdates">{{ checking ? t("正在查…") : t("检查新版本") }}</button>
        </span>
      </div>
      <div v-if="list?.problem" class="settings-banner warn">{{ list.problem }}</div>
      <div class="set-card">
        <div v-if="list && !plugins.length" class="set-row"><span class="muted small">{{ t("还没有装插件") }}</span></div>
        <div v-for="p in plugins" :key="p.id" class="plugin-item" :data-plugin="p.id">
          <div class="set-row">
            <PluginIcon :icon="p.icon" :size="20" />
            <div class="set-text">
              <div class="set-name">
                {{ p.name }}
                <span class="muted small mono">{{ p.version }}</span>
                <span :class="['set-badge', { warn: p.source.kind !== 'official' }]">{{ sourceBadge(p.source.kind) }}</span>
              </div>
              <PluginAdvisories v-if="unread(p.advisories).length" :advisories="unread(p.advisories)">
                <template v-if="switching === p.id">
                  <button class="ghost small" :disabled="busy" @click="enableAnyway(p)">{{ t("仍然启用") }}</button>
                  <button class="ghost small" @click="switching = ''">{{ t("取消") }}</button>
                </template>
                <template v-else>
                  <button v-if="works(p)" class="ghost small" :disabled="busy" @click="enable(p, false)">{{ t("停用") }}</button>
                  <button class="ghost small" :disabled="busy" @click="seen(p)">{{ t("知道了") }}</button>
                </template>
              </PluginAdvisories>
              <div v-if="p.problem" class="set-note">{{ p.problem }}</div>
              <div v-if="p.description" class="set-desc">{{ p.description }}</div>
              <div v-if="news(p).length || p.update?.retagged" class="plugin-news">
                <span v-for="line in news(p)" :key="line">{{ line }}</span>
                <template v-if="fetching?.id === p.id">
                  <span class="muted small" role="status">{{ t("正在取…") }}</span>
                  <button class="ghost small" @click="fetching.cancel()">{{ t("取消") }}</button>
                </template>
                <button v-else class="ghost small" :disabled="busy || !!fetching" @click="lookAtNews(p)">{{ t("看看有什么不同…") }}</button>
              </div>
              <div v-if="p.update?.problem" class="set-note">{{ t("没查到有没有新版本：{why}", { why: p.update.problem }) }}</div>
              <div v-if="noUpdate?.id === p.id" class="set-note plugin-nothing" role="alert">{{ noUpdate.why }}</div>
            </div>
            <div class="set-control">
              <button v-if="p.code && canShowPlugins()" class="ghost small" :disabled="!list?.enabled || !works(p)" @click="choosePlugin(p)">{{ t("打开") }}</button>
              <button class="ghost small" :aria-expanded="open.has(p.id)" @click="toggle(p.id)">{{ open.has(p.id) ? t("收起") : t("详情") }}</button>
              <button
                :class="['switch', { on: works(p) }]"
                role="switch"
                :aria-checked="works(p)"
                :aria-label="t('启用「{name}」', { name: p.name })"
                :disabled="busy || p.state === 'unfit' || p.state === 'broken'"
                @click="toggleOn(p)"
              >
                <span />
              </button>
            </div>
          </div>
          <div v-if="open.has(p.id)" class="plugin-more">
            <ul v-if="p.changed_files.length" class="plugin-files mono">
              <li v-for="f in p.changed_files.slice(0, 20)" :key="f.path">{{ changeText(f.change) }} {{ f.path }}</li>
              <li v-if="p.changed_files.length > 20">{{ t("还有 {n} 个文件", { n: p.changed_files.length - 20 }) }}</li>
            </ul>
            <button v-if="p.state === 'changed'" class="ghost small" @click="lookAtChanged(p)">{{ p.source.kind === "official" || p.source.kind === "listed" ? t("重新下载…") : t("看看现在的内容…") }}</button>
            <PluginAdvisories v-if="p.advisories.length && !unread(p.advisories).length" :advisories="p.advisories" />
            <p v-for="(n, i) in p.notices" :key="i" :class="['plugin-notice', n.kind]">
              {{ n.text }}<strong v-if="n.strong">{{ n.strong }}</strong>
            </p>
            <label v-for="x in p.permissions" :key="x.name" class="plugin-permission">
              <input type="checkbox" :checked="x.allowed" :disabled="busy" @change="allow(p, x.name, !x.allowed)" />
              <span>
                {{ x.title }}<span class="muted small">{{ x.what }}</span>
                <span class="muted small">{{ t("插件作者的说法：{why}", { why: x.why }) }}</span>
              </span>
            </label>
            <label v-if="seesPaths(p)" class="plugin-permission">
              <input type="checkbox" :checked="p.hide_home" :disabled="busy" @change="hideHome(p, !p.hide_home)" />
              <span>{{ t("把路径里的用户文件夹换成 ~ 再给它") }}</span>
            </label>
            <label v-if="p.permissions.some((x) => x.name === 'basket.stage')" class="plugin-permission">
              <input type="checkbox" :checked="p.ask_basket" :disabled="busy" @change="askBasket(p, !p.ask_basket)" />
              <span>{{ t("往删除篮里放东西之前先问我") }}</span>
            </label>
            <fieldset v-if="p.places.length && canShowPlugins()" class="plugin-places">
              <legend class="small">{{ t("出现在哪") }}</legend>
              <label v-for="x in p.places" :key="x.place" class="plugin-permission">
                <input type="checkbox" :checked="x.shown" :disabled="busy" @change="showIn(p, x)" />
                <span>{{ placeText(x) }}</span>
              </label>
              <span v-if="plugins.length > 1" class="plugin-buttons">
                <button class="ghost small" :disabled="busy || p === plugins[0]" @click="move(p, -1)">{{ t("往前排") }}</button>
                <button class="ghost small" :disabled="busy || p === plugins.at(-1)" @click="move(p, 1)">{{ t("往后排") }}</button>
              </span>
            </fieldset>
            <PluginFields v-if="p.code && p.state === 'good'" :key="p.version" :plugin="p" :busy="busy" :wanted="wanted?.plugin === p.id ? wanted.field : ''" :keys="list?.keys" @list="list = $event" />
            <p v-if="p.code && works(p)" class="muted small plugin-cost">
              {{ p.cpu_ms ? t("这次启动以来，SpaceKnife 替它查询用了 {time} 处理器时间。", { time: fmtDuration(p.cpu_ms / 1000) }) : t("这次启动以来，SpaceKnife 还没有替它算过什么。") }}{{ t("这些查询最多占大约四分之一的核，让着你自己的操作") }}
            </p>
            <div v-if="p.following" class="plugin-notice warn plugin-follow">
              <span>{{ t("开发中：它跟着 {path} 的改动重新载入，没有人看过新的代码。关掉 SpaceKnife 就停", { path: p.following }) }}</span>
              <button class="ghost small" :disabled="busy" @click="follow(p.id, '')">{{ t("停下") }}</button>
            </div>
            <div v-else-if="synced?.id === p.id" class="plugin-notice warn plugin-follow">
              <span>{{ t("这个文件夹由 {service} 同步：能改你网盘的人和别的电脑，也能换掉这里运行的代码", { service: synced.by }) }}</span>
              <button class="ghost small" :disabled="busy" @click="follow(p.id, synced.folder, true)">{{ t("仍然跟着它") }}</button>
              <button class="ghost small" @click="synced = null">{{ t("取消") }}</button>
            </div>
            <p class="muted small plugin-facts">
              {{ [authorText(p), p.license, t("{n} 个文件", { n: p.files }), fmtSize(p.bytes), p.installed_at ? t("{when} 装的", { when: fmtWhen(new Date(p.installed_at * 1000).toISOString()) }) : "", p.id].filter(Boolean).join(" · ") }}
            </p>
            <div v-if="goingBack === p.id" class="plugin-back">
              <PluginAdvisories v-if="p.previous_advisories.length" :advisories="p.previous_advisories" />
              <span class="class-confirm">
                <span class="small">{{ p.code ? t("退回 {version}？它的设置和存的数据也回到更新之前", { version: p.previous }) : t("退回 {version}？", { version: p.previous }) }}</span>
                <button class="danger-btn small" :disabled="busy" @click="rollback(p)">{{ p.previous_advisories.length ? t("仍然退回") : t("确定") }}</button>
                <button class="ghost small" @click="goingBack = ''">{{ t("取消") }}</button>
              </span>
            </div>
            <div class="plugin-buttons">
              <button v-if="p.previous && goingBack !== p.id" class="ghost small" :disabled="busy" @click="goingBack = p.id">{{ t("退回 {version}…", { version: p.previous }) }}</button>
              <ConfirmButton
                v-if="p.code && p.source.kind === 'file' && works(p) && !p.following && !list?.no_code"
                :label="t('开发：跟着文件夹…')"
                :ask="t('给写插件的人用。选你打包出来的文件夹，以后它一变，插件就重新载入，不再给你看改了什么。新的代码能用的，只有你给过它的权限。')"
                :disabled="busy"
                @yes="pickFollowed(p)"
              />
              <ConfirmButton v-if="p.code" :label="t('卸载，留着数据…')" :ask="p.previous_apart ? t('删掉插件，留着它存的数据？上次用 {version} 时存的不留。', { version: p.previous }) : t('删掉插件，留着它存的数据？')" :disabled="busy" @yes="uninstall(p, true)" />
              <ConfirmButton :label="t('卸载…')" :ask="p.code ? t('删掉插件和它存的数据、密钥？') : t('删掉这个扩展包？')" :disabled="busy" @yes="uninstall(p, false)" />
            </div>
          </div>
        </div>
        <SetRow v-for="l in list?.left ?? []" :key="l.id" :name="t('「{name}」留下的数据', { name: l.name })" :desc="t('已经卸载（{version}），重新装的时候可以接着用', { version: l.version })">
          <ConfirmButton :label="t('删掉…')" :ask="t('删掉它存的数据？')" :disabled="busy" @yes="uninstall(l, false)" />
        </SetRow>
      </div>
    </section>
    <div class="plugins-side">
      <section class="set-group" :aria-label="t('从别处安装')">
        <div class="set-group-head">
          <h2>{{ t("从别处安装") }}</h2>
        </div>
        <div class="set-card">
          <SetRow :name="t('从文件安装')" :desc="t('选一个 .skplugin 文件，或者插件的文件夹。装之前会先说明它能做什么；安装只复制文件，不运行任何东西')">
            <button class="ghost small" :disabled="busy" @click="pickFile"><Icon name="file" :size="14" /> {{ t("选文件…") }}</button>
            <button class="ghost small" :disabled="busy" @click="pickFolder"><Icon name="folder" :size="14" /> {{ t("选文件夹…") }}</button>
          </SetRow>
          <SetRow :name="t('从仓库地址安装')" :desc="t('https:// 开头的 git 仓库，插件不在最上面一层时后面加 #文件夹。装的是某一个版本，有新的会提示，不会自己更新')">
            <input v-model="repository" class="set-text-input" type="url" spellcheck="false" placeholder="https://github.com/lenny/tools" :aria-label="t('仓库地址')" :disabled="!!fetching" @keydown.enter="repository && look({ repository })" />
            <button v-if="!fetching || fetching.id" class="ghost small" :disabled="busy || !!fetching || !repository.trim()" @click="look({ repository })">{{ t("查看…") }}</button>
            <template v-else>
              <span class="muted small" role="status">{{ t("正在取…") }}</span>
              <button class="ghost small" @click="fetching.cancel()">{{ t("取消") }}</button>
            </template>
          </SetRow>
          <div v-if="nothing" class="set-row"><span class="set-error plugin-nothing" role="alert">{{ nothing }}</span></div>
        </div>
      </section>
      <section v-if="offers.listed.length" class="set-group" :aria-label="t('第三方插件')">
        <div class="set-group-head">
          <h2>{{ t("第三方插件") }}</h2>
          <span class="muted small">{{ t("SpaceKnife 只做基本检查，不保证没有风险") }}</span>
        </div>
        <div class="set-card">
          <SetRow v-for="o in offers.listed" :key="o.id" :name="o.name" :desc="o.description">
            <span v-if="noUpdate?.id === o.id" class="set-error plugin-nothing" role="alert">{{ noUpdate.why }}</span>
            <span v-if="!o.version" class="muted small">{{ o.problem }}</span>
            <template v-else-if="fetching?.id === o.id">
              <span class="muted small" role="status">{{ t("正在取…") }}</span>
              <button class="ghost small" @click="fetching.cancel()">{{ t("取消") }}</button>
            </template>
            <button v-else class="ghost small" :disabled="busy || !!fetching" @click="look({ catalog: o.id })">{{ t("安装…") }}</button>
          </SetRow>
        </div>
      </section>
      <!-- the other settings of plugins: how repositories are reached -->
      <slot />
      <section v-if="sideKeys" class="set-group" :aria-label="t('密钥和风险提示')">
        <div class="set-group-head">
          <h2>{{ t("密钥和风险提示") }}</h2>
        </div>
        <div class="set-card">
          <SetRow v-if="catalog" :name="t('风险提示')" :desc="t('SpaceKnife 知道哪个插件有问题，会在它旁边写明原因和建议。程序不会替你停用它，用不用由你决定。{state}', { state: advisoriesText })">
            <span v-if="catalog.old" class="set-error">{{ t("超过 14 天没有取到新的，可能漏掉了什么") }}</span>
            <button class="ghost small" :disabled="busy || checking" @click="fetchCatalog(true)">{{ checking ? t("正在取…") : t("现在核对") }}</button>
          </SetRow>
          <SetRow v-if="list?.keys" :name="t('插件的密钥')" :desc="t('把这台电脑上的全部删掉：包括别的 SpaceKnife 副本填的，和已经删掉的便携版在系统凭据库里留下的')">
            <ConfirmButton :label="t('全部清掉…')" :ask="t('删掉这台电脑上所有插件的密钥？')" :disabled="busy" @yes="change(() => call('plugin.forget_keys', { sealed_only: false }))" />
          </SetRow>
          <SetRow v-if="less" :name="t('这台电脑上少一层系统隔离')" :desc="less" />
          <SetRow v-if="list?.no_code" :name="t('现在只能装扩展包')" :desc="list.no_code" />
        </div>
      </section>
    </div>
  </div>
  <PluginDialog v-if="preview" :key="preview.preview_id" :preview="preview" :all-off="!list?.enabled" :less="less" :busy="busy || !!fetching" @install="install" @version="lookAt" @close="(fetching?.cancel(), (preview = null))" />
</template>
