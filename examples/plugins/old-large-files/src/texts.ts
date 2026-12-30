// Every word on the page, in each language. (What SpaceKnife itself shows of the plugin, its name and
// its settings, is in plugin.toml.)
// 页面上的每一句话，各种语言都在这里。（插件的名字、设置这些由 SpaceKnife 显示的，在 plugin.toml 里。）

const en = {
  looking: "Looking for old files…",
  scanning: "The scan is still running. The list comes when it is done.",
  noScan: "Open a scan first. This page then lists the large files in it that have not been changed for a long time.",
  denied: "This plugin may not read your scans. You can allow it in SpaceKnife's settings, under Plugins.",
  failed: "The list could not be made. Go to another folder and back to try again.",

  // A whole sentence each, not pieces to be put together: other languages have another order.
  // 每条都是整句话，不拿碎片去拼：别的语言语序不一样。
  found: (files: number, large: string, period: string, size: string) =>
    `${files.toLocaleString("en")} ${files === 1 ? "file" : "files"} over ${large} not changed for ${period}: ${size} together.`,
  nothing: (large: string, period: string) => `There is no file over ${large} here that has not been changed for ${period}.`,
  onlyTheLargest: (rows: number) => `These are the ${rows} largest.`,
  // Its keys are the values that the setting has in plugin.toml: a new choice there needs its words here.
  // 键就是 plugin.toml 里那个设置的几个值：那边多一个选项，这里就要多一句。
  periods: { "6mon": "half a year", "1y": "a year", "2y": "two years" } as Record<string, string>,
  changed: (day: Date) => `Changed ${day.toLocaleDateString("en", { dateStyle: "medium" })}`,

  notUnused: "Not changed doesn't mean not needed: photos, films and backups rarely change.",
  showOnlyThese: "Show only these in the picture",
  mayNotChangeView: "This plugin may not change the picture. You can allow it in SpaceKnife's settings, under Plugins.",
  tryAgain: "That didn't work. Please try again in a moment.",
};

export type Texts = typeof en;

const zh: Texts = {
  looking: "正在找很久没改的文件……",
  scanning: "扫描还没有完，完了以后列表就出来。",
  noScan: "先打开一次扫描，这里会列出其中很久没有改动过的大文件。",
  denied: "这个插件没有读取扫描的权限。可以在 SpaceKnife 设置的「插件」里打开。",
  failed: "列表没有做出来。换到别的文件夹再回来，就会重试。",

  found: (files, large, period, size) => `有 ${files.toLocaleString("zh-CN")} 个超过 ${large} 的文件${period}没有改过，一共 ${size}。`,
  nothing: (large, period) => `这里没有超过 ${large}、又${period}没有改过的文件。`,
  onlyTheLargest: (rows) => `上面是其中最大的 ${rows} 个。`,
  periods: { "6mon": "半年", "1y": "一年", "2y": "两年" },
  changed: (day) => `${day.toLocaleDateString("zh-CN", { dateStyle: "long" })}改过`,

  notUnused: "没改过不等于没有用：照片、影片和备份本来就很少改动。",
  showOnlyThese: "图上只显示这些",
  mayNotChangeView: "这个插件没有切换视图的权限。可以在 SpaceKnife 设置的「插件」里打开。",
  tryAgain: "没有成功，请过一会儿再试。",
};

const languages: Record<string, Texts> = { en, zh };

/** `language` is `en`, `zh-CN` …: the part before the `-` is enough here.
 *  language 是 en、zh-CN 这样的，这里看「-」前面那段就够了。 */
export const textsFor = (language: string) => languages[language.split("-")[0]] ?? en;
