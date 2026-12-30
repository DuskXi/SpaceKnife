// Where something is that the picture leaves out (the backend's `hidden` of what is lit): in a hidden
// folder (「隐藏文件夹」 on), or in the recycle bin (「回收站」 off). It is in the scan and in every list
// all the same, so what is pointed at there says why no block lights up.

import { t } from "@/lib/i18n";

import { get } from "./store";

export function leftOut(viewId: string): string {
  const s = get().views[viewId]?.state;
  if (!s?.has_trash || s.show_trash) return t("在隐藏的文件夹里，没有画出");
  const folders = s.hide_folders && s.hidden_folders > 0;
  if (window.sk.platform === "darwin") return folders ? t("在隐藏的文件夹或废纸篓里，没有画出") : t("在废纸篓里，没有画出");
  return folders ? t("在隐藏的文件夹或回收站里，没有画出") : t("在回收站里，没有画出");
}
