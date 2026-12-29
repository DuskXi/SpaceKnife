// The program's Delete basket: what this page puts there, and takes out again. It deletes nothing.

import { t } from "./core/i18n.js";
import { isInside } from "./core/paths.js";
import { h, visible } from "./ui/dom.js";

/** The program lets a plugin have this many items in it. */
export const MOST_IN_BASKET = 200;

/** For so long the program doesn't ask again about what the user said no to (asking.rs, NO_FOR). */
const NO_FOR = 300_000;

/** @param o `say(text, …more)` tells the user something; `changed()`: what is in it, or whether the program is
 *  asking, has changed */
export function basketOf({ say, changed }) {
  const declined = new Map(); // paths the user said no to, and when
  const basket = {
    items: [], // { path, mine } of what is in it
    asking: false, // whether the program is asking the user before it puts something there
    // (a group is some small files of a folder, not the folder)
    has: (path) => basket.items.some((b) => b.kind !== "group" && (b.path === path || isInside(path, b.path))),
    async read() {
      basket.items = await sk.tools.call("deletion_basket").then((b) => b.items, () => []);
    },
    /** Takes everything out again that was put in from here, now or earlier; what the user put in stays. */
    async takeOut() {
      try {
        const r = await sk.tools.call("unstage_own");
        basket.items = r.basket.items;
        changed();
        say(t("从删除篮里取出了 {n} 项。", { n: r.taken_out.length }));
      } catch (e) {
        say(t("没有取出来：{why}", { why: e.message }));
      }
    },
    /** The program asks the user first, all of it at once (docs/plugins.md, section 5.4): the page only says
     *  where to look, and waits as long as they take. → the paths that were put in, or were there already */
    async stage(scan_id, paths) {
      basket.asking = true;
      changed();
      say(t("程序在问你要不要放：看它的对话框，或者面板最上面的那一条。"));
      try {
        const r = await sk.tools.call("stage_for_deletion", { scan_id, paths });
        if (r.basket) basket.items = r.basket.items;
        const refused = r.refused ?? [];
        const covered = Math.max(r.merged ?? 0, r.already_covered ?? 0); // (two names for the same)
        // (the reasons are the program's, in the user's language: that they said no twice just now, for one)
        const why = [...refused.map((x) => [x.path, x.reason]), ...(r.not_in_scan ?? []).map((p) => [p, t("已经不在扫描里了")])];
        say(
          [
            r.added > 0 ? t("放进删除篮 {n} 项。去那里看一遍，再决定删不删。", { n: r.added }) : t("没有新放进去的。"),
            covered > 0 && t("另有 {n} 项已经在删除篮里了。", { n: covered }),
            refused.length > 0 && t("没有放进去的都还勾着，理由在下面。"),
            refused.some((x) => performance.now() - (declined.get(x.path) ?? -Infinity) < NO_FOR) && t("你刚选过「不放」的，过几分钟可以再按，或者在视图里自己把它放进删除篮。"),
          ].filter(Boolean).join(" "),
          why.length > 0 && h("details", { open: true }, h("summary", null, t("{n} 项没有放进去", { n: why.length })), h("ul", null, why.map(([path, reason]) => h("li", null, h("code", null, visible(path)), ` ${reason}`)))),
        );
        const kept = new Set(refused.map((x) => x.path));
        return paths.filter((p) => !kept.has(p));
      } catch (e) {
        if (e.code === "DECLINED") for (const path of paths) declined.set(path, performance.now());
        const texts = {
          PERMISSION_DENIED: "没有往删除篮里放东西的权限：在设置的「插件」页里打开它。",
          DECLINED: "一项也没有放：你选了「不放」，或者没有回答。勾着的都还在，去掉不要的可以再按。",
          NOT_ASKED_NOW: "你连着几次选了「不放」，程序暂时不再问，一项也没有放。过一会儿再按，或者在视图里自己放进删除篮。勾都还在。",
          BUSY: "程序正在问你别的，答完再放。",
        };
        say(texts[e.code] ? t(texts[e.code]) : t("没有放进去：{why}", { why: e.message }));
        return [];
      } finally {
        basket.asking = false;
      }
    },
  };
  return basket;
}
