// 「开发者清理」插件的验收，在真的程序里走一遍：装上、扫描、列出、勾选、放进删除篮、取出、导出。
//   node tests/plugins/dev-cleanup/run.mjs --cli <spaceknife-cli> [--out <文件夹>]
//   node tests/plugins/dev-cleanup/run.mjs --shell tauri --app <带调试口的程序> [--out <文件夹>]
//
// 扫描的是 tree.mjs 建的假项目；从头到尾不真的删除任何东西，最后核对一个文件没少。
// Tauri 的程序在 Windows 上要改两行才有调试口（window.rs、plugin_view_windows.rs 把
// SK_TEST_WEBVIEW_ARGS、SK_TEST_PLUGIN_ARGS 接在启动参数后面），只在测试时改，不提交。
// Windows 本机要在隐藏桌面里跑（packaging/hidden-desktop.ps1）。SK_TEST_WORK：假项目和数据放哪，不能在
// 系统的临时文件夹里（见 tree.mjs）。--out：每一步的面板存成图片。
// --in-home：用户文件夹就是假项目里的 disk/code。程序默认把它换成 `~` 再给插件，大多数人的代码就在那里
// （审查 DC-37 是这样漏掉的）。
// --many <文件夹>：改为扫描一棵很大的树（many.mjs 造的），看面板里多快、能不能停、主界面卡不卡。

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { Page, sleep, startProgram, until } from "./program.mjs";
import { cloudIn, makeTree, workFolder } from "./tree.mjs";

const ROOT = resolve(import.meta.dirname, "../../..");
const { values: o } = parseArgs({ options: { shell: { type: "string", default: "electron" }, cli: { type: "string" }, app: { type: "string" }, out: { type: "string" }, many: { type: "string" }, "in-home": { type: "boolean" } } });
// 从本地装的不能用 spaceknife. 开头的 id，也不能自称 SpaceKnife：测试装的是改了这两处的一份
const ID = "lenny.dev-cleanup";
const problems = [];
const check = (ok, text) => (ok ? console.log(`✓ ${text}`) : (problems.push(text), console.log(`✗ ${text}`)));
/** 做得成就用它的结果，做不成是 null。 */
const quietly = (f) => {
  try {
    return f();
  } catch {
    return null;
  }
};
/** 一个文件夹里的全部，每样一行，带着大小。列的时候刚好没了的（别的程序的临时文件夹）跳过：要是原来就有的，
 *  和开始时的一比，照样看得出少了。 */
const listing = (dir) => {
  const lines = [];
  const walk = (at) => {
    for (const e of quietly(() => readdirSync(join(dir, at), { withFileTypes: true })) ?? []) {
      const f = join(at, e.name);
      const s = quietly(() => statSync(join(dir, f)));
      if (s) lines.push(`${f} ${s.isFile() ? s.size : ""}`);
      if (e.isDirectory()) walk(f);
    }
  };
  walk("");
  return lines.sort().join("\n");
};

const work = workFolder();
const disk = o.many ? resolve(o.many) : join(work.dir, "disk");
if (!o.many) makeTree(disk);
// （WebView2 按 USERPROFILE 找这几个文件夹，没有就起不来）
if (o["in-home"]) for (const d of ["Local/Temp", "LocalLow", "Roaming"]) mkdirSync(join(disk, "code", "AppData", d), { recursive: true });
const before = o.many ? "" : listing(disk);
const dir = join(work.dir, "plugin");
cpSync(join(ROOT, "plugins", "spaceknife.dev-cleanup"), dir, { recursive: true });
const toml = join(dir, "plugin.toml");
writeFileSync(toml, readFileSync(toml, "utf8").replace('id = "spaceknife.dev-cleanup"', `id = "${ID}"`).replace('author = "SpaceKnife"', 'author = "Lenny"').replace('host = ">=0.3.8"', 'host = ">=0.3.7"')); // 开发中的程序版本号还没改
const under = (...p) => join(disk, ...p);
const homeDir = o["in-home"] ? under("code") : null;
/** 同一个地方，插件看到的写法。 */
const seen = (...p) => (homeDir && p[0] === "code" ? join("~", ...p.slice(1)) : under(...p));
if (o.out) mkdirSync(o.out, { recursive: true });

let app, ui;
const shot = async (name, page = ui) => o.out && page.shot(join(o.out, `${name}.png`)).catch(() => {});
const basket = async () => (await app.backend.call("basket.list")).items;
const done = (seconds = 30) => until(() => ui.has("没有读文件内容"), "查完", seconds);
/** 切到主界面的一个标签：按下时就切，不等松开。 */
const switchTo = (title) =>
  app.main.eval(`(() => {
    const t = [...document.querySelectorAll(".tab")].find((x) => x.innerText.includes(${JSON.stringify(title)}));
    const r = t.getBoundingClientRect();
    for (const type of ["pointerdown", "pointerup", "click"]) t.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, isPrimary: true, clientX: r.left + 20, clientY: r.top + 10 }));
  })()`);
/** 面板离开原处以后，主界面半秒里不收点击和按键（docs/plugins.md 第 5.3 节）：等过去。 */
const leave = () => sleep(700);
/** 插件的页面跟上了主界面：看得见，和主界面给它的地方一样宽，也按这个宽度画完了。挪面板、切标签以后
 *  要晚零点几秒，藏着的时候宽只有 2；没跟上就去点、去按，会落空。 */
async function settled() {
  await until(async () => {
    const given = await app.main.eval(`Math.round(document.querySelector(".plugin-place")?.getBoundingClientRect().width ?? 0)`);
    return given > 2 && (await ui.eval(`document.hidden ? 0 : innerWidth`)) === given;
  }, "插件的页面跟上主界面");
  await ui.eval(`Promise.race([new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(ok, 100)))), new Promise((ok) => setTimeout(ok, 1000))])`);
}
/** 像用户那样把面板挪到别处：它标题栏上的「放在哪」。 */
async function moveTo(where) {
  await app.main.eval(`document.querySelector(".plugin-where > button").click()`);
  await until(() => app.main.eval(`(() => { const b = [...document.querySelectorAll(".plugin-where .menu-item")].find((e) => e.innerText.trim() === ${JSON.stringify(where)}); b?.click(); return !!b; })()`), `「放在哪」里的「${where}」`);
  await until(() => app.main.eval(`!!document.querySelector(".plugin-column.in-tab") === ${where === "整页"}`), `面板在「${where}」`);
  await settled();
}
/** 在命令面板里写几个字，按回车。 */
async function palette(text) {
  await leave();
  await app.main.eval(`window.focus()`);
  await app.main.key("k", { code: "KeyK", vk: 75, modifiers: 2 });
  await until(() => app.main.eval(`!!document.activeElement?.matches("input")`), "命令面板");
  await app.main.call("Input.insertText", { text });
  await sleep(700);
  await app.main.key("Enter", { vk: 13, text: "\r" });
}
/** 像用户那样打开一次扫描：命令面板里写路径。 */
async function scanDisk(seconds = 30) {
  await palette(disk);
  await until(async () => (await app.backend.call("scan.list")).scans.some((s) => s.state === "done"), "扫描完", seconds);
}
/** 展开一个项目。 */
const row = (name) => `[...document.querySelectorAll(".project")].find((e) => e.querySelector(".name").innerText === ${JSON.stringify(name)})`;
const openProject = (name) => ui.eval(`(() => { const h = ${row(name)}.querySelector(".head"); if (![h.getAttribute("aria-expanded"), h.getAttribute("aria-current")].includes("true")) h.click(); })()`);
const rowText = (name) => ui.eval(`${row(name)}?.innerText ?? ""`);
const foot = () => ui.text(".foot");
/** 按「放进删除篮」，再在程序自己的框里答（docs/plugins.md 第 5.4 节）；返回框里写的。说过一次「不放」
 *  以后，或者一分钟里问得多了，不弹对话框，先是面板上面的一条，点开才是。 */
async function put(yes = true) {
  await ui.click("放进删除篮");
  const text = await until(() => app.main.eval(`(() => {
    const box = document.querySelector(".plugin-question");
    if (!box) document.querySelector(".plugin-notice-bar .ghost")?.click();
    return box?.querySelector(".primary:not(:disabled)") && box.innerText;
  })()`), "程序的询问");
  await shot(yes ? "05b-程序的询问" : "05a-程序的询问", app.main);
  await app.main.eval(`document.querySelector(".plugin-question ${yes ? ".primary" : ".ghost"}").click()`);
  return text;
}
const set = (label, value) => ui.eval(`(() => { const s = [...document.querySelectorAll(".pick")].find((e) => e.firstChild.textContent === ${JSON.stringify(label)}).querySelector("select"); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
/** 一项的勾选框锁着，并写着已经在删除篮里。 */
const locked = async (name, ...path) => {
  await openProject(name);
  const wanted = JSON.stringify(seen("code", name, ...path));
  return ui.eval(`(() => { const b = [...document.querySelectorAll("[data-path]")].find((e) => e.dataset.path === ${wanted}); return b.disabled && b.parentElement.innerText.includes(document.documentElement.lang.startsWith("zh") ? "已经在删除篮里" : "In the Delete basket already"); })()`);
};
const names = () => ui.eval(`[...document.querySelectorAll(".project .name")].map((e) => e.innerText)`);

const STEPS = {
  async 启用对话框() {
    const press = (text) => until(() => app.main.eval(`(() => { const b = [...document.querySelectorAll("button, .settings-nav-item")].find((e) => (e.innerText.trim().startsWith(${JSON.stringify(text)}) || e.getAttribute("aria-label")?.startsWith(${JSON.stringify(text)})) && !e.disabled); b?.click(); return !!b; })()`), `主界面的「${text}」`);
    await press("设置");
    await press("插件");
    await app.main.eval(`window.sk.dialog.openFolders = async () => [${JSON.stringify(dir)}]`);
    await press("选文件夹…");
    await until(() => app.main.eval(`!!document.querySelector(".plugin-dialog")`), "启用的对话框");
    const text = (await app.main.text(".plugin-dialog")).replace(/\s+/g, " ");
    await shot("00-启用对话框", app.main);
    const wanted = ["开始页", "它不能联网", "你扫描过的文件名、路径、大小和时间", "删除篮", "它不能删除"];
    const missing = wanted.filter((x) => !text.includes(x));
    check(!missing.length, `启用对话框写着不能联网、看得到什么、不能删除${missing.length ? `；没有：${missing.join("、")}\n${text}` : ""}`);
    await app.main.eval(`document.querySelector(".plugin-dialog .primary").click()`);
    const mine = await until(async () => (await app.backend.call("plugin.list")).plugins.find((x) => x.id === ID && x.enabled), "启用了");
    check(mine.permissions.map((p) => p.name).sort().join() === "basket.stage,files.save,scan.read", "只要三样权限");
  },

  async 从开始页打开() {
    // 装好以后开始页就有一张卡；没有扫描时点它，开成整页的标签
    await switchTo("新扫描");
    const card = await until(() => app.main.eval(`document.querySelector(".plugin-card")?.innerText`), "开始页的卡片");
    check(card.includes("开发者清理") && card.includes("找能重新生成的开发文件") && card.includes("一般能重新生成"), "开始页有它的卡片");
    await shot("01a-开始页", app.main);
    await app.main.eval(`document.querySelector(".plugin-card button").click()`);
    ui = await app.panel(ID);
    await until(() => ui.has("还没有打开的扫描"), "空的面板");
    check(await ui.has("先在 SpaceKnife 里扫描你放代码的盘或文件夹"), "没有扫描：说明怎么开始");
    check((await ui.eval("innerWidth")) >= 760 && (await app.main.eval(`!!document.querySelector(".plugin-column.in-tab")`)), "开成了整页的标签");
    await shot("01-没有扫描");
    // 后面几步在右侧的面板里走，整页的另有一步
    await moveTo("右栏");
    await until(async () => (await ui.eval("innerWidth")) < 760, "挪到右侧");
  },

  async 扫完自己开始找() {
    await scanDisk();
    await done();
    const offer = await app.main.eval(`document.querySelector(".scan-done .plugin-offer")?.innerText ?? ""`);
    check(offer.includes("找能重新生成的开发文件") && offer.includes("开发者清理"), `扫完时图的上方有它的按钮：${offer}`);
    const all = await names();
    if (homeDir) check((await rowText("web-app")).includes("~") || (await ui.eval(`!!document.querySelector('.path[title*="~"]')`)), "用户文件夹写成 ~");
    check(all.includes("web-app") && all.includes("mono/packages/a") && all.includes("cargo-out"), `列出了项目：${all.length} 个`);
    check(!all.some((n) => /家庭照片|in-place|stuff|library|靶场/.test(n)), "不该认的没有列");
    const web = await rowText("web-app");
    check(/node_modules\s+\d/.test(web) && /前端框架的构建产物\s+\d/.test(web), "项目上写着各类占多少");
    check(/源码上次改动\s+7 个月前/.test(web), `写着源码多久没动：${web.replace(/\s+/g, " ")}`);
    check((await rowText("feature")).includes("git 工作树"), "工作树标出来了");
    check(process.platform === "darwin" || (await rowText("notes-app")).includes("由 Nextcloud 同步"), "由云盘同步的标出来了");
    check((await foot()).includes("还没有选") && !(await ui.eval(`!!document.querySelector("input:checked")`)), "默认什么都没有勾");
    await shot("02-项目");
    await openProject("web-app");
    await ui.eval(`${row("web-app")}.querySelectorAll("details").forEach((d) => (d.open = true))`);
    const open = await rowText("web-app");
    check(["旁边有 package.json", "要重新下载", "npm install", "会丢什么"].every((x) => open.includes(x)), "展开：凭什么认的、怎么重新生成、会丢什么");
    await ui.eval(`${row("web-app")}.scrollIntoView()`);
    await shot("03-展开");
  },

  async 程序画的进度() {
    // 在忙的时候，程序在标题栏下面画一条（docs/plugins.md 第 5.7 节）；插件自己只留四步的数和找到了多少
    const again = () => ui.eval(`document.querySelector(".top [aria-label='重新查']").click()`);
    const bar = () => app.main.eval(`document.querySelector(".plugin-busy")?.innerText ?? ""`);
    await again();
    const said = await until(async () => { const x = await bar(); return x.includes("停下") ? x : null; }, "程序画的进度条");
    check(/^插件说：正在/.test(said), `程序画着进度：${said.replace(/\s+/g, " ")}`);
    check(await ui.eval(`(() => { const e = document.querySelector(".steps"); return e.innerText.includes("找文件夹") && !e.querySelector(".line").getClientRects().length && ![...e.querySelectorAll("button")].some((b) => b.getClientRects().length); })()`), "插件里不再重复那行字和「停止」");
    await shot("02a-正在查", app.main);
    await shot("02b-正在查-插件里");
    const from = Date.now();
    await app.main.eval(`[...document.querySelectorAll(".plugin-busy button")].find((b) => b.innerText.trim() === "停下").click()`);
    await until(async () => !(await bar()), "进度条收起来");
    check((await ui.text()).includes("停下来了"), `按程序的「停下」就停：${Date.now() - from} 毫秒以后进度条收起来了`);
    // 查完时鼠标正在列表上：插件里的那一块先不收，指着的那一行不动（审查 DC-59；程序那一条收起来是整个插件一起动）
    await again();
    await until(() => ui.eval(`document.querySelector(".top [aria-label='重新查']").disabled && document.querySelectorAll(".project").length > 3 && /查日期\\s*\\d+ \\/ /.test(document.querySelector(".steps").innerText)`), "又在查，已经列出几个");
    const [x, y] = JSON.parse(await ui.eval(`(() => { const e = document.querySelector(".project .head"); e.scrollIntoView({ block: "center" }); const r = e.getBoundingClientRect(); return JSON.stringify([Math.round(r.left + 20), Math.round(r.top + r.height / 2)]); })()`));
    await ui.call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await until(() => ui.eval(`!document.querySelector(".top [aria-label='重新查']").disabled`), "查完", 30);
    check((await ui.text(".steps")).includes("查完了"), `查完时鼠标在列表上，进度那一块不收：${(await ui.text(".steps")).split("\n").at(-1)}`);
    await shot("02c-查完了");
    await ui.click(".steps [aria-label='收起']");
    check(await ui.eval(`document.querySelector(".steps").hidden`), "按「收起」就收");
    check((await names()).includes("web-app") && !(await ui.text()).includes("停下来了"), "再查一遍，照样查得完");
  },

  async 筛选和半年没动的() {
    await set("没动多久", "180");
    check((await names()).join() === "old-app", `180 天以上：${(await names()).join("、")}（web-app 的产物是刚写的，mono/packages/a 的仓库昨天还在改，都不算）`);
    await set("没动多久", "0");
    await set("类别", "rust");
    const rust = await names();
    check(rust.length === 4 && rust.includes("cargo-out"), `只看 Rust：${rust.join("、")}`);
    await set("类别", "");
    await ui.click("选中半年没动的");
    check(/选了 1 项/.test(await foot()), `快捷选择：${(await foot()).split("\n")[0]}`);
    await set("类别", "rust");
    check((await foot()).includes("其中 1 项现在看不见"), "选中的被筛掉时，下面写明");
    await set("类别", "");
    await shot("04-半年没动的");
    await ui.click("全部不选");
    check((await foot()).includes("还没有选"), "全部不选");
  },

  async 放进删除篮() {
    check((await basket()).length === 0, "之前删除篮是空的");
    // 先答一次「不放」，用另外一项：说过不放的，5 分钟内再要，程序不问就拒绝
    await openProject("java");
    await ui.click(`[data-path=${JSON.stringify(seen("code", "java", "target"))}]`);
    await put(false);
    await until(() => ui.has("一项也没有放"), "说没有放");
    check((await basket()).length === 0 && (await foot()).includes("选了 1 项") && !(await foot()).includes("等你回答"), "答「不放」：一项没进去，勾着的还在，按钮又能按了");
    // 马上再按：还会问，变成面板上面的一条；同一样第二次说「不放」以后，不问就当作不放（DC-29）
    await put(false);
    await until(async () => !(await foot()).includes("等你回答"), "第二次也答了");
    await ui.click("放进删除篮");
    await until(() => ui.has("过几分钟可以再按"), "说怎么办");
    const said = await ui.text(".news");
    check((await basket()).length === 0 && (await foot()).includes("选了 1 项") && said.includes("没有同意") && !/the user/.test(said), "说过两次「不放」再按：说清楚原因和怎么办，勾还在");
    await ui.click("全部不选");
    await openProject("rust-tool");
    await ui.click(`[data-path=${JSON.stringify(seen("code", "rust-tool", "target"))}]`);
    await openProject("web-app");
    await ui.click(`[data-path=${JSON.stringify(seen("code", "web-app", "node_modules"))}]`);
    check(/选了 2 项/.test(await foot()), `合计跟着勾选变：${(await foot()).split("\n")[0]}`);
    check(await ui.eval(`${row("web-app")}.querySelector("[data-all]").indeterminate`), "项目的框：选了一部分");
    const asked = await put();
    check(["rust-tool\\target", "web-app\\node_modules", "放进去还不会删除"].every((x) => asked.includes(x)), "程序只问一次，两项都写着");
    const items = await until(async () => ((await basket()).length === 2 ? basket() : null), "删除篮里有 2 项");
    check(items.every((i) => i.plugin === ID), "标着是这个插件放的");
    await until(() => ui.has("放进删除篮 2 项"), "面板上说放进了几项");
    check(await locked("rust-tool", "target"), "放进去的不能再勾，写着已经在删除篮里");
    await shot("05-放进去了");
    check(existsSync(under("code", "rust-tool", "target", "CACHEDIR.TAG")), "放进去不等于删除：文件还在");
  },

  async 取出() {
    // 用户自己也放了一项：取出时不能带走它
    const { scan_id } = (await app.backend.call("scan.list")).scans[0];
    const { node } = await app.backend.call("tree.find", { scan_id, path: under("code", "java", "target") });
    await app.backend.call("basket.add", { scan_id, nodes: [node.id] });
    check((await foot()).includes("有 2 项是从这里放进去的"), "下面写着这里放了几项");
    await ui.click("全部取出");
    await until(() => ui.has("从删除篮里取出了 2 项"), "取出来了");
    const left = await basket();
    check(left.length === 1 && left[0].path.endsWith("target") && left[0].path.includes("java"), "取出的是这里放的全部，用户自己放的还在");
    check(!(await foot()).includes("从这里放进去的"), "取出以后不再写");
    await ui.click(`[data-path=${JSON.stringify(seen("code", "rust-tool", "target"))}]`);
    await put();
    await until(async () => (await basket()).length === 2, "取出来的可以再放");
    check(true, "取出来的可以再勾、再放");
  },

  async 用户自己也在往里放() {
    // 真的删除篮：上级已经由用户放进去的，不说成新放的（DC-14）。一组小文件（DC-13）只能从视图的方块
    // 放进去，在 review-ui.test.mjs 里用模拟的删除篮测
    const { scan_id } = (await app.backend.call("scan.list")).scans[0];
    const node = async (...path) => (await app.backend.call("tree.find", { scan_id, path: under(...path) })).node.id;
    await openProject("old-app");
    await ui.click(`[data-path=${JSON.stringify(seen("code", "old-app", "node_modules"))}]`);
    await app.backend.call("basket.add", { scan_id, nodes: [await node("code", "old-app")] });
    // 用户在插件页关掉了询问：直接放，不弹框
    await app.backend.call("plugin.ask_basket", { id: ID, ask: false });
    await ui.click("放进删除篮");
    await until(() => ui.has("没有新放进去的"), "说放进了几项");
    check(await ui.has("另有 1 项已经在删除篮里了"), "上级已经由用户放进去：说清楚这次没有新放的");
    const mine = (await basket()).filter((i) => i.path === under("code", "old-app"));
    await app.backend.call("basket.remove", { ids: mine.map((i) => i.id) });
    await ui.eval(`dispatchEvent(new Event("focus"))`);
    await sleep(500);
  },

  async 拿不准和共用缓存() {
    await ui.click("拿不准");
    const text = await ui.text(".list");
    check(["odd", "没有看到 cargo、Maven 或 sbt 留下的东西", "版本库（src/mine）", "照片", "手写的 launch.vs.json", "旁边没有依赖清单", "pipx"].every((x) => text.includes(x)), "拿不准的说明了原因");
    await shot("06-拿不准");
    await ui.click("共用缓存");
    const caches = await ui.text(".list");
    check(["Cargo 的下载缓存", "npm cache clean --force", "一整个 Linux 的虚拟盘", "这里不会替你运行"].every((x) => caches.includes(x)), "共用缓存写着官方命令，不能勾选");
    check(!(await ui.eval(`!!document.querySelector(".list input")`)) && !(await ui.eval(`document.querySelector(".foot").offsetHeight`)), "这一栏没有勾选框和放进删除篮的按钮");
    await ui.click(".commands code");
    check((await ui.eval(`String(getSelection())`)).length > 5, "点一下命令就选中，可以复制");
    await shot("07-共用缓存");
  },

  async 导出和定位() {
    const file = join(work.dir, "list.csv");
    await app.main.eval(`window.sk.dialog.saveFile = async () => ${JSON.stringify(file)}`);
    await ui.click("项目");
    await ui.click("把现在的列表存成 CSV");
    const csv = await until(() => existsSync(file) && readFileSync(file, "utf8"), "CSV 存下来了");
    check(csv.startsWith("\ufeff项目,") && csv.includes(seen("code", "web-app", "node_modules")) && csv.split("\r\n").length > 15, `导出：${csv.split("\r\n").length - 2} 行`);
    await openProject("java");
    await ui.eval(`${row("java")}.querySelector(".folder .path").setAttribute("data-c", "")`);
    await ui.click("[data-c]");
    const at = await until(async () => (await ui.eval(`sk.context()`)).scan.selected?.length && ui.eval(`sk.context().then((c) => JSON.stringify(c.scan))`), "在视图里定位");
    check(at.includes("java"), `点路径在视图里定位：${at.slice(0, 200)}`);
  },

  async 详情栏的入口() {
    // 上一步在视图里选中了 java/target；收起面板就看得到详情栏
    const selected = JSON.parse(await ui.eval(`sk.context().then((c) => JSON.stringify(c.scan))`)).selected;
    await app.main.eval(`document.querySelector(".plugin-panel [aria-label='显示详情栏，插件继续运行']").click()`);
    const button = await until(() => app.main.eval(`[...document.querySelectorAll(".inspector:not(.plugin-panel) button")].find((b) => b.innerText.includes("在这里找能重新生成的"))?.innerText`), "详情栏的按钮");
    check(button.includes("开发者清理"), `详情栏里有它的按钮：${button}`);
    await shot("07b-详情栏", app.main);
    await app.main.eval(`[...document.querySelectorAll(".inspector:not(.plugin-panel) button")].find((b) => b.innerText.includes("在这里找能重新生成的")).click()`);
    await until(async () => (await ui.eval(`document.querySelector(".top select").value`)) === selected, "只看选中的");
    check(true, "从详情栏打开：只看选中的文件夹");
    await until(() => app.main.eval(`document.querySelector(".plugin-column")?.offsetWidth > 0`), "面板又出来了");
    await set("看哪里", "");
    await done();

    // 放大到 web-app、没有选中里面的东西：详情栏说的是 web-app，找的也要是它（DC-33）
    const where = () => ui.eval(`sk.context().then((c) => JSON.stringify(c.scan))`).then(JSON.parse);
    await openProject("web-app");
    await ui.eval(`[...${row("web-app")}.querySelectorAll(".path.narrow")][0].setAttribute("data-w", "")`);
    await ui.click("[data-w]");
    await until(async () => (await where()).selected === seen("code", "web-app"), "选中 web-app");
    await app.main.eval(`document.querySelector(".plugin-panel [aria-label='显示详情栏，插件继续运行']").click()`);
    await leave();
    await app.main.eval(`(document.querySelector("canvas")?.closest("[tabindex]") ?? document.querySelector("canvas")).focus()`);
    await app.main.key("Enter", { vk: 13, text: "\r" });
    await until(async () => (await where()).folder === seen("code", "web-app"), "放大到 web-app");
    for (let i = 0; i < 3 && (await where()).selected; i++) await app.main.key("Escape", { vk: 27 }).then(() => sleep(300));
    const now = await where();
    check(now.folder === seen("code", "web-app") && !now.selected, `放大了，没有选中东西：${JSON.stringify(now)}`);
    await app.main.eval(`[...document.querySelectorAll(".inspector:not(.plugin-panel) button")].find((b) => b.innerText.includes("在这里找能重新生成的")).click()`);
    await until(async () => (await ui.eval(`document.querySelector(".top select").value`)) === seen("code", "web-app") && (await names()).join() === "web-app", "只看 web-app");
    check(true, "没有选中时从详情栏打开：只看当前文件夹");

    // 扫描开着，从新的开始页打开：直接看那个扫描（DC-34）
    await app.main.eval(`document.querySelector(".tab-new").click()`);
    await until(() => app.main.eval(`!!document.querySelector(".plugin-card button")`), "新的开始页");
    await app.main.eval(`document.querySelector(".plugin-card button").click()`);
    await until(async () => (await names()).length === 22, "看开着的那个扫描");
    check((await ui.eval(`document.querySelector(".top option").textContent`)).includes("disk"), "从新的开始页打开：直接看开着的扫描，写明是哪个");
    await switchTo("disk");
    await sleep(500);
    await done();
  },

  async 整页的标签() {
    await openProject("web-app");
    await ui.click(`[data-path=${JSON.stringify(seen("code", "web-app", ".next"))}]`);
    await moveTo("整页");
    await until(async () => (await ui.eval("innerWidth")) >= 760, "变宽");
    check((await foot()).includes("选了 1 项"), "挪成整页：不重新载入，勾还在");
    check(/上次看时还剩 \d/.test(await ui.text(".of-room")), `写着盘还剩多少：${(await ui.text(".of-room")).split("\n").slice(1, 4).join(" ")}`);
    check(await ui.eval(`getComputedStyle(document.querySelector(".cols")).display === "grid" && getComputedStyle(document.querySelector(".side select")).display === "none"`), "宽的时候是表格，筛选在左边");
    await ui.eval(`[...document.querySelectorAll(".side .options button")].find((b) => b.innerText.startsWith("Rust")).click()`);
    check((await names()).every((n) => ["cargo-out", "rust-tool", "feature", "sub"].includes(n)), "点左边的类别就筛选");
    await ui.eval(`document.querySelector(".side .options button[aria-pressed]").closest(".side").querySelector(".pick:last-child .options button").click()`);
    await shot("07c-整页");
    // 图表：在图上拖一个框，只看框住的；再点一下空的地方，全部回来。都不会替人勾
    check((await ui.eval(`document.querySelector(".detail h2")?.innerText`))?.length > 0 && (await ui.eval(`document.querySelectorAll(".charts .card").length`)) === 5, "右边是图表和一个项目的详情");
    const before = (await names()).length;
    await ui.eval(`document.querySelector(".plot").scrollIntoView({ block: "center" })`);
    const area = JSON.parse(await ui.eval(`(() => { const r = document.querySelector(".plot .area").getBoundingClientRect(); return JSON.stringify([r.left, r.top, r.right, r.bottom]); })()`));
    const mouse = (type, x, y) => ui.call("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
    const across = (part) => area[0] + (area[2] - area[0]) * part;
    await mouse("mousePressed", across(0.5), area[1] + 4);
    for (const x of [0.6, 0.8, 0.99]) await mouse("mouseMoved", across(x), area[3] - 4);
    await mouse("mouseReleased", across(0.99), area[3] - 4);
    const boxed = await until(async () => ((await names()).length < before ? names() : null), "只看框住的");
    check(boxed.includes("old-app") && !boxed.includes("web-app") && (await foot()).includes("选了 1 项"), `在图上框住久没动的：${boxed.join("、")}；原来勾着的不变`);
    await shot("07e-整页-框住");
    await ui.eval(`document.querySelector(".off button").click()`);
    await until(async () => (await names()).length === before, "去掉筛选");
    await openProject("web-app");
    await until(() => ui.eval(`document.querySelector(".detail").innerText.includes("npm install")`), "详情里有命令");
    check((await ui.text(".detail")).includes("package-lock.json"), "详情：写着锁文件和重新生成的命令");
    await shot("07d-整页-窗口", app.main);
    // 点路径：切到扫描的标签，插件还在
    await openProject("net");
    await ui.eval(`[...${row("net")}.querySelectorAll(".path:not(.narrow)")].at(-1).setAttribute("data-n", "")`);
    await ui.click("[data-n]");
    await until(() => app.main.eval(`document.querySelector(".tab.on")?.innerText.includes("disk")`), "切到扫描的标签");
    check(true, "整页里点路径：切到扫描的标签定位");
    await switchTo("开发者清理");
    await settled();
    await ui.click("全部不选");
    check((await foot()).includes("还没有选"), "切回来马上点「全部不选」，点得到");
    await moveTo("右栏");
    check((await ui.eval("innerWidth")) < 760, "挪回右侧，变窄");
  },

  async 键盘和主题和英文() {
    await ui.eval(`document.querySelector(".tabs [aria-selected=true]").focus()`);
    await ui.key("ArrowRight", { vk: 39 });
    check((await ui.eval(`document.activeElement.innerText`)).startsWith("拿不准"), "标签可以用方向键换");
    await ui.key("ArrowLeft", { vk: 37 });
    await ui.eval(`document.querySelector(".project .head").focus()`);
    const expanded = () => ui.eval(`document.activeElement.getAttribute("aria-expanded")`);
    const first = await expanded();
    await ui.key("Enter", { vk: 13, text: "\r" });
    const then = await expanded();
    check(["true", "false"].includes(first) && then === (first === "true" ? "false" : "true"), `回车展开、收起一个项目，焦点还在原处：${first} → ${then}，宽 ${await ui.eval("innerWidth")}`);
    await app.backend.call("settings.update", { values: { "appearance.theme": "dark" } });
    await until(() => ui.eval(`document.documentElement.dataset.theme === "dark"`), "换成深色");
    await shot("08-深色");
    await app.backend.call("settings.update", { values: { "general.language": "en" } });
    await until(() => ui.has("Only names, places"), "开着的面板换成英文");
    const now = await ui.text();
    check(!/[\u4e00-\u9fff]/.test(now.replaceAll("资料", "")), `开着的时候换语言，马上全是英文${/.*[\u4e00-\u9fff].*/.exec(now)?.[0] ?? ""}`);
    ui.close();
    await app.main.eval(`document.querySelector(".plugin-panel .inspector-tools > .icon-btn:last-child").click()`); // 关闭插件
    await sleep(600);
    await app.backend.call("plugin.show", { id: ID });
    ui = await app.panel(ID);
    await until(() => ui.has("Only names, places"), "英文的面板", 30);
    const text = (await ui.text()).replaceAll("资料", "");
    check(!/[\u4e00-\u9fff]/.test(text), `界面全是英文${/.*[\u4e00-\u9fff].*/.exec(text)?.[0] ?? ""}`);
    check(await locked("rust-tool", "target"), "重新打开也知道哪些已经在删除篮里");
    await shot("09-英文");
  },

  async 命令() {
    await app.backend.call("settings.update", { values: { "general.language": "zh-CN", "appearance.theme": "light" } });
    const { view } = app.backend.events.findLast((e) => e.method === "plugin.view" && e.params.news === "ready").params;
    await sleep(300);
    const at = JSON.parse(await ui.eval(`sk.context().then((c) => JSON.stringify(c.scan))`));
    await app.backend.call("plugin.command", { view, command: "folder" });
    await until(async () => (await ui.eval(`document.querySelector(".top select").value`)) === (at.folder ?? ""), "看当前文件夹");
    check(true, `命令「看当前文件夹」：${at.folder}`);
    // 选中的是 net（在整页里点过它的路径）
    await app.backend.call("plugin.command", { view, command: "selected" });
    await until(async () => (await ui.eval(`document.querySelector(".top select").value`)) === at.selected && (await names()).join() === "net", "只看选中的");
    check(true, `命令「在这里找」：只看 ${at.selected}`);
    await app.backend.call("plugin.command", { view, command: "whole" });
    await until(async () => (await names()).length === 22, "看整个扫描");
    check(true, "命令「找能重新生成的开发文件」：看整个扫描");
    // 面板关着时，从命令面板选：打开面板的那个命令不能丢
    ui.close();
    await app.main.eval(`document.querySelector(".plugin-panel .inspector-tools > .icon-btn:last-child").click()`); // 关闭插件
    await sleep(600);
    await palette("看当前文件夹");
    ui = await app.panel(ID);
    await until(async () => (await ui.eval(`document.querySelector(".top select").value`)) === at.folder && (await names()).length === 22, "打开就只看当前文件夹");
    check(true, "从命令面板打开：命令没有丢");
  },
};

const MANY = {
  启用对话框: STEPS.启用对话框,
  从开始页打开: STEPS.从开始页打开,
  async 很大的扫描() {
    await scanDisk(120);
    let from = Date.now();
    const slowest = (async () => {
      let worst = 0;
      while (from) {
        const t = Date.now();
        await app.main.eval("1");
        worst = Math.max(worst, Date.now() - t);
        await sleep(50);
      }
      return worst;
    })();
    await until(async () => (await names()).length, "列出项目", 60);
    const listed = Date.now() - from;
    await done(90);
    console.log(`  列出：${(listed / 1000).toFixed(1)} 秒；日期也查完：${((Date.now() - from) / 1000).toFixed(1)} 秒`);
    from = 0;
    const worst = await slowest;
    check(worst < 500, `查的时候主界面最慢 ${worst} 毫秒就有应答`);
    check((await ui.has("再显示一些")) && (await names()).length === 100, "列表一次画 100 个，其余按需显示");
    await ui.click("再显示一些");
    check((await names()).length === 200, "再显示一些");
    await ui.click("重新查");
    await until(async () => (await names()).length > 3, "又在查，先出来几个");
    await ui.click("停止");
    await until(() => ui.has("停下来了"), "停了", 2);
    check((await names()).length > 3, "查到一半能停，已经找到的还在");
  },
};

try {
  app = await startProgram({ ...o, home: join(work.dir, "home"), env: { ...(!o.many && cloudIn(work.dir, join(disk, "cloud"))), ...(homeDir && { USERPROFILE: homeDir, HOME: homeDir }) } });
  for (const [name, run] of Object.entries(o.many ? MANY : STEPS)) {
    const t = Date.now();
    await run();
    console.log(`  （${name}，${((Date.now() - t) / 1000).toFixed(1)} 秒）`);
  }
} catch (e) {
  problems.push(String(e.message));
  console.log(`✗ ${e.stack}`);
  if (ui) console.log(`  页面觉得自己${(await ui.eval("document.hidden").catch(() => null)) ? "看不见（查询会很慢）" : "看得见"}；主界面上：${await app.main.eval(`JSON.stringify({ 标签: document.querySelector(".tab.on")?.innerText, 面板: (() => { const r = document.querySelector(".plugin-place")?.getBoundingClientRect(); return r && [r.left, r.top, r.width, r.height].map(Math.round); })(), 浮着的: [...document.querySelectorAll(".menu, .dialog, .toast, .op-toast, .modal, [role=dialog]")].filter((e) => e.getClientRects().length).map((e) => e.className + "：" + e.innerText.slice(0, 40)) })`).catch(() => "？")}`);
  if (ui) console.log(`  面板上写着：${(await ui.text().catch(() => "（看不到）")).slice(0, 1500)}`);
  // 视图是不是被关掉了、为什么
  if (app) console.log(`  插件视图的事件：${app.backend.events.filter((e) => e.method.startsWith("plugin.")).slice(-8).map((e) => `${e.method} ${JSON.stringify(e.params)}`.slice(0, 300)).join("\n    ")}`);
  if (ui) await shot("出错时");
  if (app?.main) await shot("出错时-主界面", app.main);
} finally {
  if (app) {
    const { lines } = await app.backend.call("plugin.log", { id: ID }).catch(() => ({ lines: [] }));
    const errors = lines.filter((l) => l.level === "error" || l.level === "warn");
    check(!errors.length, `插件的输出里没有错${errors.map((l) => `\n  ${l.text}`).join("")}`);
    const { requests } = await app.backend.call("plugin.requests", { id: ID }).catch(() => ({ requests: [] }));
    check(!requests.length, "没有发过任何联网请求");
    // （用户文件夹在里面时，系统和显卡驱动会往里写自己的东西：只看原来的少没少）
    const after = o.many ? "" : listing(disk);
    const lost = before.split("\n").filter((line) => !after.split("\n").includes(line));
    if (!o.many) check(!lost.length && (homeDir || after === before), `从头到尾，硬盘上一个文件没少${lost.slice(0, 5).map((l) => `\n  ${l}`).join("")}`);
    await app.stop();
  }
  try {
    work.remove();
  } catch {}
}
console.log(problems.length ? `\n${problems.length} 项没过` : "\n全部通过");
process.exit(problems.length ? 1 : 0);
