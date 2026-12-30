<!-- Where the keys of all plugins are kept (docs/plugins.md, section 7.3): said beside the fields
     where they are typed, before one is saved, with the other ways to choose from. What a way means
     is said for the one that is looked at, before it is used. -->
<script setup lang="ts">
import { computed, ref, watch } from "vue";

import ConfirmButton from "@/components/pages/ConfirmButton.vue";
import { t } from "@/lib/i18n";
import type { PluginKeys, PluginList } from "@/protocol/generated";
import { call } from "@/state/actions";

type PluginKeyPlace = PluginKeys["place"];

const props = defineProps<{ keys: PluginKeys; busy: boolean }>();
const emit = defineEmits<{ list: [PluginList] }>();

const look = ref<PluginKeyPlace>(props.keys.place);
watch(
  () => props.keys.place,
  (p) => (look.value = p),
);
const passphrase = ref("");
const again = ref("");
const problem = ref("");
const under = ref(false);

const name = (p: PluginKeyPlace) =>
  ({
    system: t("这台电脑的系统凭据库"),
    sealed: props.keys.portable ? t("跟着文件夹走，用口令加密") : t("程序的文件夹里，用口令加密"),
    file: props.keys.portable ? t("跟着文件夹走，不加密") : t("程序的文件夹里，不加密"),
    memory: t("只用这一次"),
  })[p];
const meaning = computed(
  () =>
    ({
      system: props.keys.portable ? t("由系统加密，重启后还在。不跟着文件夹走：换一台电脑要重新填；删掉整个文件夹，这里的也还在，要在下面清掉。") : t("由系统加密，重启后还在。"),
      sealed: t("用你的口令加密，重启后还在，每次启动后第一次用到时问一次口令。口令忘了找不回来，只能重新填密钥。"),
      file: t("重启后还在。拿到这个文件夹的人就能用你的密钥。"),
      memory: t("哪里都不存，退出程序就忘，下次要重新填。"),
    })[look.value],
);
/** a new passphrase is typed twice: there is no way back from a slip */
const fresh = computed(() => look.value === "sealed" && !props.keys.sealed);
const ready = computed(() => look.value !== "sealed" || (props.keys.sealed && !props.keys.locked) || (!!passphrase.value && (!fresh.value || passphrase.value === again.value)));

async function run(work: () => Promise<PluginList>): Promise<void> {
  problem.value = "";
  under.value = true;
  try {
    emit("list", await work());
    passphrase.value = again.value = "";
  } catch (err) {
    problem.value = err instanceof Error ? err.message : String(err);
  } finally {
    under.value = false;
  }
}
const use = () => run(() => call("plugin.keys", { place: look.value, passphrase: look.value === "sealed" ? passphrase.value : "" }));
const unlock = () => run(() => call("plugin.unlock", { passphrase: passphrase.value }));
const forgotten = () => run(() => call("plugin.forget_keys", { sealed_only: true }));
</script>

<template>
  <div class="plugin-field plugin-keys">
    <label for="plugin-key-place">{{ t("密钥存在哪（所有插件一样）") }}</label>
    <span class="plugin-input">
      <select v-if="keys.offers.length > 1" id="plugin-key-place" v-model="look" class="set-text-input" :disabled="busy || under">
        <option v-for="o in keys.offers" :key="o" :value="o">{{ name(o) }}</option>
      </select>
      <span v-else id="plugin-key-place">{{ name(keys.place) }}</span>
      <button v-if="look !== keys.place" class="ghost small" :disabled="busy || under || !ready" @click="use">{{ t("改成这样存") }}</button>
    </span>
    <span class="muted small">{{ meaning }}<template v-if="look !== keys.place">{{ t("已经填的会一起搬过去，原来那里的删掉。") }}</template></span>
    <span v-if="keys.no_system" class="set-note">{{ t("系统的凭据库现在用不了：{why}", { why: keys.no_system }) }}</span>
    <template v-if="look === 'sealed' && (fresh || keys.locked)">
      <span class="plugin-input">
        <input v-model="passphrase" class="set-text-input" type="password" autocomplete="off" :aria-label="t('口令')" :placeholder="fresh ? t('想一个口令') : t('口令')" @keydown.enter="ready && (look === keys.place ? unlock() : use())" />
        <input v-if="fresh" v-model="again" class="set-text-input" type="password" autocomplete="off" :aria-label="t('再输入一次口令')" :placeholder="t('再输入一次')" @keydown.enter="ready && use()" />
        <button v-if="look === keys.place" class="ghost small" :disabled="busy || under || !passphrase" @click="unlock">{{ t("解锁") }}</button>
        <ConfirmButton v-if="!fresh" :label="t('忘了口令…')" :ask="t('删掉用这个口令加密的密钥，重新填？')" :disabled="busy || under" @yes="forgotten" />
      </span>
      <span v-if="fresh && again && passphrase !== again" class="set-error">{{ t("两次输入的不一样") }}</span>
      <span v-if="fresh" class="muted small">{{ t("短的、全是数字的，拿到文件的人很快能试出来；用几个词连起来更好。") }}</span>
      <span class="muted small">{{ t("SpaceKnife 只在这里和插件的标题栏下面问口令，插件自己的页面不会问。") }}</span>
    </template>
    <span v-if="problem" class="set-error" role="alert">{{ problem }}</span>
  </div>
</template>
