const en = {
  none: "Open a scan: this shows what is largest in the folder you are looking at.",
  empty: "There is nothing in this folder.",
  denied: "This plugin may not read your scans. You can allow it in the settings, under Plugins.",
  failed: "That didn't work.",
};
const zh: typeof en = {
  none: "先打开一次扫描：这里会列出你正在看的文件夹里最大的东西。",
  empty: "这个文件夹里什么都没有。",
  denied: "这个插件没有读取扫描的权限。可以在设置的「插件」里打开。",
  failed: "没有成功。",
};

export const texts = (language = "en") => (language.startsWith("zh") ? zh : en);
