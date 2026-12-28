// 真测里窗口的替身。真测不开窗口：`show` 照 docs/plugins.md 第 5.2 节答，只记下模型要做什么；程序自己有这个
// 工具时用它的说明。「扫描」只在要的时候给，用户总说不扫，不会真的去扫。放进删除篮之前程序的询问也由它答（yes）。

import { existsSync } from "node:fs";
import { parse } from "node:path";

const SHOW = {
  name: "show",
  title: "Show",
  description: "Change what the user sees in SpaceKnife's window: open a scan's tab, zoom to a folder or select a file, outline items, switch the chart, levels and colours, set the filter, point at a part of the window. Every argument is optional; only what you give is changed. The user sees that it was you and can go back with one click. The answer says what was done, what was not and why, and what is on the screen now.",
  input_schema: {
    type: "object",
    properties: {
      scan_id: { type: "string", description: "Which scan; without it the one in front" },
      path: { type: "string", description: "A folder: zoom to it. A file: select it in its folder" },
      highlight: { type: "array", items: { type: "string" }, description: "Up to 20 paths to outline on the map" },
      visual: { type: "string", enum: ["treemap", "flame", "polar"], description: "The kind of chart: treemap, flame graph, polar flame graph" },
      depth: { type: "integer", description: "How many levels are drawn, 1 to 15" },
      colors: { type: "string", enum: ["type", "age", "branch", "flat"], description: "type: by class of file; age: by when it was changed; branch: one colour for each top folder; flat: folders and files only" },
      filter: { type: "string", description: "A filter in SpaceKnife's syntax; empty clears it" },
      point_at: { type: "string", enum: ["breadcrumbs", "filter", "visuals", "depth", "colors", "basket", "details", "progress", "free_space"], description: "A part of the window to point at" },
      note: { type: "string", description: "One sentence shown beside what is outlined or pointed at" },
      back: { type: "boolean", description: "true: back to how it was before you changed it" },
    },
  },
};
const SCAN = { name: "scan", title: "Scan", description: "Scan folders or drives. Large ones are first shown to the user, who may decline.", input_schema: { type: "object", required: ["paths"], properties: { paths: { type: "array", items: { type: "string" }, description: "Absolute paths" } } } };
const DRIVES = { name: "list_drives", title: "List drives", description: "The drives of this computer: size, used and free space.", input_schema: { type: "object", properties: {} } };

const GB = 2 ** 30;

/** 包住全局的 `sk`；返回的对象记着现在屏幕上是什么（now）、要求切换的参数（shown）、要扫几次（scans）；`scan` 设成
 *  true 时模型有「扫描」，用户总说不扫；设成 "yes" 时答应，`drives` 设成 true 时能看盘有多大（造的：假文件夹所在的那个盘 60 GB，还空 9 GB）。 */
export function standIn(root) {
  const real = globalThis.sk;
  const w = { scan: false, drives: false, yes: false };
  w.reset = () => Object.assign(w, { shown: [], scans: 0, asked: [], now: { folder: root, visual: "treemap", depth: 4, colors: "type", filter: "" } });
  w.reset();
  const mine = {
    show(a) {
      w.shown.push(a);
      // 像程序那样：不认得的参数和值，整个退回
      for (const [k, v] of Object.entries(a)) {
        const p = SHOW.input_schema.properties[k];
        if (!p || (p.enum && !p.enum.includes(v))) throw Object.assign(new Error(`invalid arguments: unknown ${p ? `variant \`${v}\`, expected one of ${p.enum.map((x) => `\`${x}\``).join(", ")}` : `field \`${k}\``}`), { code: "BAD_REQUEST" });
      }
      const [done, not_done] = [[], []];
      const missing = (what, paths) => not_done.push({ what, why: "not in this scan", paths });
      if (a.path) existsSync(a.path) ? (done.push("path"), (w.now.folder = a.path)) : missing("path", [a.path]);
      const all = [a.highlight ?? []].flat();
      const [yes, no] = [all.filter((p) => existsSync(p)), all.filter((p) => !existsSync(p))];
      if (yes.length) (done.push("highlight"), (w.now.outlined = yes));
      if (no.length) missing("highlight", no);
      for (const [k, to] of [["visual", "visual"], ["depth", "depth"], ["colors", "colors"], ["filter", "filter"], ["point_at", "pointing_at"]]) if (a[k] !== undefined) (done.push(k), (w.now[to] = a[k]));
      return { done, not_done, on_screen: w.now };
    },
    async scan() {
      w.scans++;
      // 「答应」的时候：给的就是已经扫好的那个假文件夹，不会真的去扫
      if (w.scan === "yes") {
        const { scans } = await real.tools.call("list_scans", {});
        return real.tools.call("scan_status", { scan_id: scans[0].scan_id });
      }
      throw Object.assign(new Error("The user was asked and said no to this scan. Don't ask for it again; the scans that are open can still be used (list_scans)."), { code: "DECLINED" });
    },
    stage_for_deletion(a, o) {
      w.asked.push({ paths: [a.paths].flat(), yes: w.yes });
      if (!w.yes) throw Object.assign(new Error("The user was asked and said no: nothing was put into the Delete basket. Don't ask for it again."), { code: "DECLINED" });
      return real.tools.call("stage_for_deletion", a, o);
    },
    list_drives: () => ({ drives: [{ path: parse(root).root, label: "Lenny", total: 60 * GB, total_text: "60.0 GB", free: 9 * GB, free_text: "9.0 GB", used: 51 * GB, used_text: "51.0 GB", used_percent: 85 }, { path: "D:\\", label: "Data", total: 4e12, total_text: "3.6 TB", free: 1e12, free_text: "931 GB", used: 3e12, used_text: "2.7 TB", used_percent: 75 }] }),
  };
  globalThis.sk = {
    ...real,
    // 插件连的是本机的转发口；算钱要看主机名，这里说出真正去的地方
    endpoints: { ...real.endpoints, get: async (id) => (id === "claude" ? { host: "api.anthropic.com", reach: "public" } : real.endpoints.get(id)) },
    tools: {
      async list() {
        const all = await real.tools.list();
        return [...all.filter((t) => t.name === "stage_for_deletion" || !(t.name in mine)), all.find((t) => t.name === "show") ?? SHOW, ...(w.scan ? [SCAN] : []), ...(w.scan || w.drives ? [DRIVES] : [])];
      },
      call: async (name, args, o) => (name in mine ? mine[name](args, o) : real.tools.call(name, args, o)),
    },
  };
  return w;
}
