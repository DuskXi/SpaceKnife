// What the tools do, in a word: for the parts of the context.

import { t } from "../core/i18n.js";

const NAMES = {
  describe: () => t("看一处"),
  list_children: () => t("列出文件夹"),
  find: () => t("查找"),
  cleanup_candidates: () => t("能清理的"),
  chart: () => t("画图"),
  calc: () => t("算一算"),
  design_chart: () => t("画图"),
  show: () => t("切换视图"),
  scan: () => t("扫描"),
  scan_status: () => t("扫描"),
  list_scans: () => t("打开的扫描"),
  list_drives: () => t("有哪些盘"),
  list_snapshots: () => t("保存的快照"),
  open_snapshot: () => t("保存的快照"),
  compare_folders: () => t("对比文件夹"),
  stage_for_deletion: () => t("删除篮"),
  deletion_basket: () => t("删除篮"),
  unstage_own: () => t("删除篮"),
};
export const toolName = (name) => NAMES[name]?.() ?? name;
