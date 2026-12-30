// 整个页面上的行为（page.mjs：happy-dom 里跑插件真的页面，要先在 apps/desktop 里 pnpm install）：
//   node --test tests/plugins/ai-chat/page.test.mjs
// 审查提的那些在 review.test.mjs；这里是改的时候想到的边角。页面在一个进程里只能开一次，所以每条各起一个
// 子进程，同时跑。

import * as disk from "./disk.mjs";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { describe, test } from "node:test";

import { startFake } from "./fake.mjs";
import { clock, eventually, openPage, PATIENCE, scene, sleep, until } from "./page.mjs";

const scan = { scan_id: "s1", folder: "C:\\data", selected: "", filter: "", filter_syntax: "skf" };
const tools = () => ({
  describe: { run: (a) => ({ path: a.path ?? "C:\\data", kind: "dir", size_on_disk_text: "5 B" }) },
  stage_for_deletion: { run: (a) => ({ added: a.paths.length, merged: 0, refused: [] }) },
});
const CLOUD = { name: "big:120b-cloud", size: 380, remote_host: "https://ollama.com", capabilities: ["completion", "tools"] };
const settings = (service, more = {}) => ({ service, models: { ollama: "fake:tools", claude: "claude-test-5", gemini: "models/gemini-test", openai: "fake:tools" }, options: {}, extra: "", ...more });

let fake;
let at;
const open = (service, o = {}) => openPage({ at, tools: tools(), scan, store: { settings: settings(service, o.settings) }, ...o });
const kept = (p) => [p.host.store.get("chats")?.length ?? 0, [...p.host.store.keys()].filter((k) => k.startsWith("chat/")).length];
const words = (r) => r.body.messages.findLast((m) => m.role === "user").content;
/** 鼠标移到一处。 */
const point = (p, e) => e.dispatchEvent(new p.window.Event("pointerover", { bubbles: true }));
async function change(p, service) {
  if (!p.all("input[name=service]").length) p.click("设置");
  await until(() => p.all("input[name=service]").length === 4, "设置页");
  p.all("input[name=service]")[["ollama", "claude", "gemini", "openai"].indexOf(service)].dispatchEvent(new p.window.Event("change", { bubbles: true }));
  await until(() => p.host.store.get("settings").service === service, "换了服务");
  await until(() => p.all(".models button").length, "模型");
}
async function startDownload(p) {
  p.click("设置");
  await until(() => p.all("input[placeholder='qwen3:8b']").length, "下载框");
  p.all("input[placeholder='qwen3:8b']")[0].value = "some:8b";
  p.click("下载…");
  await until(() => p.button("开始下载"), "确认");
  p.click("开始下载");
  await until(() => p.button("停下") && fake.pulls === 1, "在下载");
}

const KNOWN = { under: "C:\\data", count: 1, more: false, candidates: [{ path: "C:\\data\\web\\node_modules", what: "node_modules 依赖目录", cleanup: "safe" }, { path: "C:\\data\\Work", what: "垃圾", from_extension_pack: "某个扩展包" }] };
const LISTED = { m: { id: "claude-haiku-5-5", modalities: { output: ["text"] }, cost: { input: 9, output: 9 } } };
const CASES = {
  async "说能删、SpaceKnife 却不认得的：路径旁边有记号，下面有一句话；存盘再打开还在"() {
    const p = await open("claude");
    p.host.tools.cleanup_candidates = { run: () => KNOWN };
    p.host.tools.describe = { run: () => ({ path: "C:\\data", kind: "dir", largest_items: ["Documents", "web\\node_modules", "Work"].map((n) => ({ path: `C:\\data\\${n}`, name: n, kind: "dir", size_on_disk: 5 })) }) };
    fake.answer = ({ turn }) => (turn ? { text: "`Documents` 是缓存，可以放心删。\n\n`web\\node_modules` 也可以清理。\n\n`Work` 是最大的一个。" } : { calls: [{ name: "describe", args: { scan_id: "s1" } }] });
    p.ask("哪几项最大，不用画图");
    await p.idle();
    await until(() => p.all(".md .unsure").length, "记号");
    assert.deepEqual(p.all(".md .unsure").map((e) => e.previousSibling.textContent), ["Documents"]);
    assert.match(p.all(".md .unsure")[0].getAttribute("title"), /SpaceKnife 不认得这是什么，能不能删只是模型的看法/);
    assert.match(p.text(".foot"), /能不能删只是模型的看法。删之前自己看一眼。/);
    assert.ok(JSON.stringify([...p.host.store.values()]).includes('"unsure":[{"path":"C:'));
  },
  async "算式里、参数里的编号写错：只有那一处不成，扫描本身开着，同一次里别的算式和后面的调用照常能用"() {
    const p = await open("claude");
    const said = [];
    const known = (a) => { for (const id of [a.scan_id, a.older_scan_id, a.left_scan_id]) if (id !== undefined && id !== "s1") throw Object.assign(new Error(`unknown scan: ${id}`), { code: "UNKNOWN_SCAN" }); };
    p.host.tools.list_scans = { run: () => ({ scans: [{ scan_id: "s1", roots: ["C:\\data"] }] }) };
    p.host.tools.describe = { run: (a) => (known(a), { path: "C:\\data", kind: "dir", size_on_disk: 5, size_on_disk_text: "5 B", files: 1 }) };
    p.host.tools.list_children = { run: (a) => (known(a), { folder: { path: "C:\\data", size_on_disk: 5 }, items: [] }) };
    const calls = [
      { name: "calc", args: { scan_id: "s1", formulas: ["d = size('C:\\data') - size('s2::C:\\data')", "e = size('C:\\data')"] } },
      { name: "chart", args: { scan_id: "s1", kind: "changes", older_scan_id: "s2" } },
      { name: "describe", args: { scan_id: "s1" } },
      { name: "calc", args: { scan_id: "s1", formulas: ["a = size('C:\\data')"] } },
    ];
    fake.answer = ({ turn, last }) => (turn && said.push(last.content), turn < calls.length ? { calls: [calls[turn]] } : { text: "好" });
    p.ask("比上次多了多少，不用画图");
    await p.idle();
    const texts = said.map((x) => (typeof x === "string" ? x : JSON.stringify(x)));
    assert.equal(texts.length, 4);
    assert.match(texts[0], /s2[^]*is not the scan_id of an open scan; these are open: s1 of/);
    assert.match(texts[0], /name[^]{0,6}e[^]*5 B/); // 同一次里写对的那一条照样算出来
    assert.match(texts[1], /unknown scan: s2[^]*s1 itself is open[^]*open_scans/);
    for (const t of texts.slice(2)) assert.doesNotMatch(t, /unknown scan|As said before|"error/, t.slice(0, 300));
  },
  async "花费：回答下面、圆环、设置里的合计；关掉就都没有"() {
    const p = await open("claude", { places: { claude: { host: "api.anthropic.com", reach: "public" } }, settings: { models: { claude: "claude-sonnet-5-6" } } });
    fake.answer = () => ({ text: "好", usage: { input: 10_000, output: 1000 } });
    p.ask("在吗");
    await until(() => /claude-sonnet-5-6 · 读了 10,000 token · 写了 1,000 token.*约 \$0\.011/.test(p.text(".answer .end")), "回答下面");
    assert.match(p.all(".cost")[0].getAttribute("title"), /没缓存的输入 40，从缓存读 9,900，写进缓存 60，输出 1,000 token.*\n按 \d{4}-\d\d-\d\d 的价目表算，以服务商的账单为准/);
    assert.match(p.text(".num"), /11k \/ .* · 约 \$0\.011/);
    p.click("设置");
    await until(() => /合计约 \$0\.011/.test(p.text(".spent")), "这个月");
    assert.match(p.text(".spent"), /claude-sonnet-5-6api\.anthropic\.com约 \$0\.0111 次请求，11k token/);
    // 自己填价
    await until(() => p.all("input[aria-label='输入']").length, "价格");
    assert.deepEqual(["输入", "输出", "从缓存读", "写进缓存"].map((n) => p.all(`input[aria-label='${n}']`)[0].getAttribute("placeholder")), ["2", "10", "0.1", "2.5"]);
    for (const [n, v] of [["输入", "0"], ["输出", "1000"]]) p.all(`input[aria-label='${n}']`)[0].value = v;
    p.all("input[aria-label='输出']")[0].dispatchEvent(new p.window.Event("change", { bubbles: true }));
    await until(() => p.host.store.get("settings").prices["api.anthropic.com claude-sonnet-5-6"], "存下");
    p.click("回到对话");
    p.ask("再问");
    await until(() => /约 \$1\.00/.test(p.text(".log")), "按自己填的");
    assert.match(p.text(".log"), /约 \$0\.011/); // 以前的不重算
    p.click("设置");
    await until(() => p.button("清零…"), "清零");
    p.click("清零…");
    p.click("清掉");
    await until(() => /这个月还没有问过/.test(p.text(".page")), "清了");
    const on = p.all(".check input").find((e) => e.parentNode.textContent.includes("算每次回答花了多少"));
    on.checked = false;
    on.dispatchEvent(new p.window.Event("change", { bubbles: true }));
    await until(() => p.host.store.get("settings").money === false && !p.text(".page").includes("来自 models.dev"), "关了");
    p.click("回到对话");
    fake.answer = () => ({ text: "第三次" });
    p.ask("又问");
    await until(() => p.text(".log").includes("第三次") && !p.busy(), "答完");
    assert.equal(p.all(".answer .end").at(-1).querySelector(".cost"), null);
  },
  async "价目表：不点「同步…」一次都不去；没勾说地址；坏的不收；取好了说变了多少，能换回来"() {
    const p = await open("claude");
    const asked = () => fake.requests.filter((r) => r.path === "/api.json").length;
    p.click("设置");
    await until(() => p.button("同步…"), "价目表");
    assert.match(p.text(".page"), /来自 models\.dev，\d{4}-\d\d-\d\d，\d{3} 个型号/);
    p.click("同步…");
    await until(() => /models\.dev 的地址还没有勾上/.test(p.text(".page")), "没勾");
    p.click(p.all("button").filter((b) => b.textContent === "去勾上…").at(-1));
    assert.deepEqual(p.asked, ["prices"]);
    assert.equal(asked(), 0);
    p.host.at.prices = p.host.at.claude;
    p.emit("settings", {});
    await sleep(200);
    assert.equal(asked(), 0); // 勾好了也不自己去取
    p.click("同步…");
    await until(() => /没有取成，还用原来那份：取回来的不是认得的价目表/.test(p.text(".page")), "坏的");
    fake.prices = { anthropic: { models: LISTED }, google: { models: LISTED }, openai: { models: LISTED } };
    p.click("同步…");
    await until(() => /取好了：1 个型号的价变了，新增 2 个，少了 \d+ 个/.test(p.text(".page")), "取好了");
    assert.equal(asked(), 2);
    p.click("换回自带的那份");
    await until(() => /换回了插件自带的那份/.test(p.text(".page")) && !p.button("换回自带的那份"), "换回");
    assert.equal(p.host.store.get("prices"), undefined);
  },
  async "点了「不带位置」：打字问、点命令、切换视图，发出去的全部请求里都没有当前文件夹、选中项和过滤式"() {
    const at = { folder: "C:\\data\\离婚协议", selected: "C:\\data\\离婚协议\\草稿.docx", filter: "律师" };
    const p = await open("claude", { reach: { claude: "public" }, scan: { ...scan, ...at } });
    p.host.tools.show = { run: (a) => (a.point_at === "x" ? Object.assign(new Error("invalid"), { code: "BAD_REQUEST" }) : { done: Object.keys(a), not_done: [], on_screen: { scan_id: "s1", ...at, visual: "treemap", colors: "type", depth: 5 } }) };
    const calls = [{ depth: 5 }, { back: true }, { point_at: "x" }];
    fake.answer = ({ turn }) => (turn < calls.length ? { calls: [{ name: "show", args: calls[turn] }] } : { text: "好" });
    p.click("提问时不带位置");
    p.ask("空间都用在哪？");
    await p.idle();
    for (const id of ["overview", "cleanup"]) {
      const n = fake.chats().length;
      p.emit("command", { id });
      await until(() => fake.chats().length > n && !p.busy(), id);
    }
    const sent = () => JSON.stringify(fake.requests.map((r) => [r.path, r.body, r.headers]));
    assert.ok(fake.chats().length >= 12);
    for (const x of ["离婚协议", "草稿", "律师"]) assert.ok(!sent().includes(x), `发出去了：${x}`);
    // 用户指着那一项问「这是什么」：只带那一项，过滤式不带
    p.emit("command", { id: "what" });
    await until(() => sent().includes("草稿") && !p.busy(), "问那一项");
    assert.ok(!sent().includes("律师"));
  },
  async "盘的根、斜杠、以标点结尾的路径：从左往右写，不颠倒"() {
    // 从末尾显示的地方是靠右往左排实现的，标点会跑到另一头，除非里面写明从左往右
    const css = readFileSync(new URL("../../../plugins/spaceknife.ai-chat/web/style.css", import.meta.url), "utf8");
    const turned = [...css.matchAll(/^([^{}\n]+)\{[^}]*direction: rtl/gm)].map((m) => m[1].trim());
    assert.ok(turned.length >= 3);
    const p = await open("openai");
    for (const folder of ["G:\\", "/", "C:\\Program Files (x86)", "~/a!"]) {
      p.emit("context", { language: "zh-CN", theme: "light", scan: { ...scan, folder } });
      assert.equal(p.all(".composer .end-of bdi[dir=ltr]").map((e) => e.textContent).join(), folder);
      p.ask("看看");
      await p.idle();
      const shown = turned.flatMap((x) => p.all(x)).filter((e) => e.textContent.trim());
      assert.ok(shown.length >= 2 && shown.some((e) => e.textContent === folder), folder);
      for (const e of shown) assert.equal([...e.childNodes].filter((n) => !(n.matches?.("bdi[dir=ltr]"))).length, 0, `${folder}：${e.outerHTML}`);
    }
  },
  async "引用图上的几项：成了输入框里的标签，能单个去掉，发出去标明是数据，问题下面点得了"() {
    const p = await open("claude", { settings: { without: true } });
    const item = (n, kind = "dir") => ({ path: `C:\\data\\${n}`, kind, size_on_disk: 2 ** 30 });
    const tags = () => p.all(".composer .quote .name").map((e) => e.textContent);
    p.emit("quote", { scan_id: "s1", items: [item("a"), item("b.iso", "file")], total: 2 });
    assert.deepEqual(tags(), ["a", "b.iso"]);
    assert.match(p.text(".composer .quote"), /1\.0 GB/);
    p.emit("quote", { scan_id: "s1", items: [item("b.iso", "file"), item("c<quoted>")], total: 2 });
    p.click("不引用 a");
    assert.deepEqual(tags(), ["b.iso", "c<quoted>"]);
    point(p, p.all(".composer .quote")[0]);
    await until(() => p.hinted.length === 1, "亮");
    point(p, p.all(".composer textarea")[0]);
    assert.deepEqual(p.hinted, [{ scan_id: "s1", paths: ["C:\\data\\b.iso"] }, null]);
    p.ask("这两个能删吗");
    await p.idle();
    assert.deepEqual(tags(), []);
    const sent = words(fake.chats()[0]).map((c) => c.text).join("");
    assert.match(sent, /^这两个能删吗\n\n<quoted about="items the user picked on the map/);
    assert.ok(sent.includes("b.iso") && !sent.includes("<view") && sent.match(/<\/quoted>/g).length === 1);
    // 问题下面：点了定位；改了再问，还带着
    p.click(p.all(".question .quote .go")[0]);
    await until(() => p.revealed.length, "定位");
    assert.equal(p.revealed[0].path, "C:\\data\\b.iso");
    p.click("改了再问");
    p.click(p.all(".editing .primary")[0]);
    await until(() => fake.chats().length === 2 && !p.busy(), "改了再问");
    assert.ok(JSON.stringify(fake.chats()[1].body).includes("b.iso"));
  },
  async "存得慢：答完了的一定已经存好；存不下来：说清楚，照样能接着问；磁盘卡住：只多等几秒（AI-93）"() {
    fake.answer = () => ({ text: "又连上了。" });
    const p = await open("openai");
    const { store } = globalThis.sk;
    const real = store.set.bind(store);
    let [kept, late] = ["", 200];
    store.set = async (k, v) => (await sleep(late), k.startsWith("chat/") && (kept = JSON.stringify(v)), real(k, v));
    p.ask("第一句");
    await p.idle();
    assert.ok(kept.includes("又连上了"), "写着答完了，还没有存好");
    // 存不下来：不等，写明为什么；答案还在，能接着问，下一次存得下就一起存好
    store.set = async () => { throw new Error("disk full"); };
    p.ask("存不下的一句");
    await until(() => p.text(".log").split("又连上了。").length === 3, "写完");
    await p.idle();
    await until(() => /没能存下来：disk full/.test(p.text("body")), "说没存下");
    store.set = async (k, v) => (k.startsWith("chat/") && (kept = JSON.stringify(v)), real(k, v));
    p.ask("又存得下了");
    await p.idle();
    assert.ok(kept.includes("存不下的一句") && kept.includes("又存得下了"), "前面没存下的那一句没有一起存好");
    // 磁盘卡住：一直存不完，写完等一会儿照样算答完（等得到就是没有一直等下去，不掐秒）
    store.set = () => new Promise(() => {});
    const from = Date.now();
    p.ask("第二句");
    await until(() => p.text(".log").split("又连上了。").length === 5, "第二句写完");
    await p.idle();
    const took = Date.now() - from;
    assert.ok(took > 1500, `只等了 ${took} 毫秒`);
  },
  async "按下的时候按钮不会被换掉：从写完到核对完，没变的按钮都留在原地，按下、松开之间正好答完也点得着"() {
    fake.answer = ({ turn }) => (turn ? { pause: 40, text: "`C:\\data\\Nope` 可以删，能腾出 900 GB。".repeat(3) } : { calls: [{ name: "list_children", args: { scan_id: "s1" } }] });
    const p = await open("openai", { tools: { ...tools(), cleanup_candidates: { run: async () => (await sleep(150), { count: 0, candidates: [] }) } } });
    // 拿下来一会儿再放回去也不行：浏览器照样不算点击
    const out = new Set();
    const label = (b) => b.getAttribute("aria-label") || b.textContent.trim();
    new window.MutationObserver((all) => {
      for (const m of all) for (const x of m.removedNodes) if (x.nodeType === 1) for (const b of [x, ...x.querySelectorAll("button, summary")]) if (b.matches("button, summary")) out.add(label(b));
    }).observe(window.document.body, { childList: true, subtree: true });
    p.ask("第一句");
    await until(() => p.text(".log").includes("900 GB"), "在写");
    const plus = p.button("新对话");
    out.clear();
    await p.settled();
    await until(() => p.all(".unsure").length, "核对的记号");
    await sleep(60);
    assert.deepEqual([...out], ["停下"], "这些被拿下来过");
    assert.ok(plus.isConnected && p.button("新对话") === plus);
    // 换对话、换页面照样变
    p.click(plus);
    assert.equal(p.text("header h1"), "新对话");
    assert.ok(p.all('header [aria-label="新对话"]')[0].disabled);
    p.click("全部对话");
    assert.equal(p.text("header h1"), "全部对话");
    p.click("回到对话");
    assert.equal(p.text("header h1"), "新对话");
  },
  async "写完了还在存的时候按回车：下一句马上发出去，不会没有反应；停下以后也一样，一句都不丢、不多发"() {
    fake.answer = ({ body }) => ({ text: `答：${body.messages.at(-1).content.split("<view")[0].trim()}。`, endless: /没完/.test(body.messages.at(-1).content.split("<view")[0]) });
    const p = await open("openai");
    const { store } = globalThis.sk;
    const real = store.set.bind(store);
    let [kept, late] = ["", 0];
    store.set = async (k, v) => (await sleep(late), k.startsWith("chat/") && (kept = JSON.stringify(v)), real(k, v));
    const enter = (text) => {
      const box = window.document.querySelector(".composer textarea");
      box.value = text;
      for (let i = 0; i < 2; i++) box.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); // 按了两下
      return box;
    };
    p.ask("第一句");
    await p.idle();
    late = 400;
    // 写完了，还在存
    p.ask("第二句");
    await until(() => p.text(".log").includes("答：第二句。"), "第二句写完");
    assert.ok(p.busy(), "这时应该还在存");
    const n = fake.requests.length;
    const box = enter("第三句");
    await eventually(() => box.value === "");
    assert.equal(box.value, "", "按了回车没有反应");
    await until(() => p.text(".log").includes("答：第三句。"), "第三句");
    assert.equal(fake.requests.length, n + 1);
    assert.equal(p.doing?.text, "在回答", "还在存的时候，程序那一行说成了别的");
    // 停下，马上又问
    enter("没完没了"); // （第三句也还在存）
    await until(() => p.text(".log").includes("再说一句"), "在写");
    window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await until(() => p.text(".log").includes("你停下了它"), "停下");
    enter("第四句");
    await until(() => p.text(".log").includes("答：第四句。"), "第四句");
    await p.idle();
    for (const x of ["第一句", "第二句", "第三句", "没完没了", "第四句"]) assert.equal(kept.split(`"${x}"`).length, 2, `${x} 存了几次`);
  },
  async "程序答得很慢时：估的记号和图一起出来，「说能删的」的记号晚一点也一定来，这段时间一直说在忙"() {
    const slow = Object.fromEntries(Object.entries({ ...tools(), ...disk.tools }).map(([k, x]) => [k, { ...x, run: async (a) => (await sleep(250), x.run(a)) }]));
    const p = await open("claude", { tools: slow });
    const HOME = disk.HOME;
    // （「≈」是估的，和图一起来；「?」是核对出来的）
    const marks = () => p.all(".chart.design .unsure").map((e) => e.textContent.trim()[0]).sort().join("");
    fake.answer = ({ turn }) => (turn ? { text: "看图。" } : { calls: [{ name: "design_chart", args: { scan_id: "s1", title: "整理以后剩 103 GB", panels: [{ mark: "waterfall", data: [{ from: "total", name: "现在" }, { from: "total", path: `${HOME}\\envs`, name: "旧东西" }, { from: "calc", name: "估的", formula: "-400 GB" }] }] } }] });
    p.ask("画一张图");
    await until(() => p.all(".chart.design").length && !p.busy(), "答完", 20_000);
    assert.match(p.text(".chart.design figcaption"), /约 103 GB/);
    assert.match(p.all(".chart.design [role=row]").at(-1).textContent, /约 103 GB/);
    assert.equal(marks().replaceAll("≈", ""), ""); // （还在核对）
    assert.equal(p.doing?.text, "在核对");
    await p.settled();
    assert.match(marks(), /[?!]/, "核对完了还没有记号");
    assert.equal(p.doing, null);
  },
  async "引用整个画面、零碎、一类、空闲：标签写明是什么，指着各亮各的，名字里的标签只是文字"() {
    const p = await open("claude", { settings: { without: true } });
    const D = "C:\\data\\<b>x";
    const tags = () => p.all(".composer .quote .name").map((e) => e.textContent);
    p.emit("quote", { scan_id: "s1", from: "class", total: 1, class: "video", filter: "<i>*.mp4", items: [{ kind: "class", class: "video", in: D, size_on_disk: 2 ** 30, files: 3 }] });
    p.emit("quote", { scan_id: "s1", from: "special", total: 1, special: { name: "unknown", size_on_disk: 2 ** 31 }, items: [{ path: D, kind: "dir", size_on_disk: 5 }] });
    p.emit("quote", { scan_id: "s1", from: "items", total: 1, items: [{ kind: "rest", in: D, size_on_disk: 2 ** 30, count: 9 }] });
    assert.deepEqual(tags(), ["<b>x 里的视频", "未知空间", "<b>x 里零碎的 9 项"]);
    // （不带位置：过滤式不带，也就不写）
    assert.ok(!p.text(".composer .quoted").includes("过滤") && !p.all(".composer .quote .go")[0].title.includes("mp4"));
    p.click("提问时带上位置");
    assert.deepEqual(tags(), ["<b>x 里的视频", "未知空间（在看 <b>x）", "<b>x 里零碎的 9 项"]);
    assert.match(p.text(".composer .quoted"), /一起带上当时的过滤：<i>\*\.mp4/);
    assert.equal(p.all(".composer .quote .go")[0].title.split("\n").length, 3); // （换行是真的换行）
    assert.equal(p.all(".composer b, .composer i").length, 0);
    assert.match(p.all(".composer .quote .go")[0].title, /过滤：<i>\*\.mp4/);
    for (const i of [0, 1, 2]) {
      const n = p.hinted.length;
      point(p, p.all(".composer .quote")[i]);
      await until(() => p.hinted.length > n && p.hinted.at(-1), "亮");
    }
    assert.deepEqual(p.hinted.filter(Boolean), [{ scan_id: "s1", paths: [D], class_id: "video" }, { scan_id: "s1", special: "unknown" }, { scan_id: "s1", paths: [D] }]);
    p.ask("这是什么");
    await p.idle();
    const sent = words(fake.chats()[0]).map((c) => c.text).join("");
    assert.ok(sent.includes("no files for") && sent.includes("filter_on_the_map") && sent.match(/<\/quoted>/g).length === 1);
    assert.deepEqual(p.all(".question .quote .name").map((e) => e.textContent), ["<b>x 里的视频", "未知空间（在看 <b>x）", "<b>x 里零碎的 9 项"]);
    // 那次扫描关了：标签下面写明；去掉时去掉的是点的那一个
    p.emit("quote", { scan_id: "s1", from: "items", total: 2, filter: "律师", items: [{ path: "C:\\data\\甲", kind: "dir" }, { path: "C:\\data\\乙", kind: "dir" }] });
    p.host.tools.list_scans = { run: () => ({ scans: [] }) };
    p.emit("context", { ...p.context });
    await until(() => /有 2 项的那次扫描已经关了/.test(p.text(".composer .quoted")), "写明关了");
    p.click("提问时不带位置");
    p.click("不引用 甲");
    assert.deepEqual(tags(), ["乙"]);
    p.click("提问时带上位置");
    assert.match(p.text(".composer .quoted"), /律师/); // （改回来，过滤式还在）
  },
  async "模型只想先看看数（numbers_only）：用户看不到这张图，数照样算有出处；接着画同样的不算重复；算不出来也不冒出一张别的图"() {
    const p = await open("claude", { tools: { ...tools(), ...disk.tools } });
    const panel = { mark: "bars", data: [{ from: "total", path: `${disk.HOME}\\envs` }, { from: "total", path: `${disk.HOME}\\datasets` }] };
    const call = (more) => ({ calls: [{ name: "design_chart", args: { scan_id: "s1", title: "草稿：probe", panels: [panel], ...more } }] });
    const envs = `${(disk.tools.describe.run({ path: `${disk.HOME}\\envs` }).size_on_disk / 2 ** 30).toFixed(1)} GB`;
    fake.answer = ({ turn }) => [call({ numbers_only: true }), { text: `环境占 ${envs}，另外 77 GB 是编的。` }][turn];
    p.ask("环境占多少");
    await p.settled();
    assert.equal(p.all(".chart").length, 0);
    assert.match(p.text(".call .what"), /只看数，不画/);
    const told = JSON.parse(p.host.store.get("chat/" + p.host.store.get("open") + "/0").messages.find((m) => m.role === "tool").text);
    assert.deepEqual([told.shown, told.panels[0].rows.length], [false, 2]);
    assert.deepEqual(p.all(".answer .unsure.number").length, 1); // （只有编的那个）
    fake.answer = ({ turn }) => [call({ numbers_only: true }), call({ title: "环境和数据集" }), { text: "看图。" }][turn];
    p.ask("画出来看看");
    await p.settled();
    assert.equal(p.all(".chart.design").length, 1);
    assert.match(p.text(".chart.design figcaption"), /环境和数据集/);
    fake.answer = ({ turn }) => (turn < 2 ? call({ numbers_only: true, panels: [{ mark: "bars", data: [{ from: "total", path: "D:\\没有这里" }] }] }) : { text: "没有。" });
    p.ask("那里呢");
    await p.settled();
    assert.equal(p.all(".chart").length, 1);
  },
  async "模型设计的图：每种图形都画得出来，数字都在表里，名字只是文字，点了能定位"() {
    const p = await open("claude", { tools: { ...tools(), ...disk.tools } });
    const evil = "<img src=x onerror=alert()>";
    const from = (from, more) => ({ data: [{ from, ...more }] });
    const panels = [
      [{ mark: "strip", ...from("matches", { query: "*" }), groups: [{ name: evil, match: ["*.ckpt"] }, { name: "模型", match: ["models"] }] }, { mark: "bars", ...from("changes", { older_scan_id: "old" }) }],
      [{ mark: "line", ...from("months", { step: "quarter" }) }, { mark: "area", ...from("months"), notes: [{ at: "", text: "" }] }],
      [{ mark: "scatter", ...from("files") }, { mark: "tree", ...from("files"), top: 6 }],
      [{ mark: "heat", ...from("children"), columns: "kinds" }, { mark: "waterfall", data: [{ from: "total", name: "现在" }, { from: "total", path: `${disk.HOME}\\datasets`, name: "旧东西", minus: true }] }],
    ];
    panels[1][1].notes = [];
    fake.answer = ({ turn }) => (turn < panels.length ? { calls: [{ name: "design_chart", args: { scan_id: "s1", title: `图 ${"甲乙丙丁"[turn]} ${evil}`, panels: panels[turn] } }] } : { text: "看图。" });
    p.ask("画给我看");
    await p.idle();
    const charts = p.all(".chart.design");
    assert.equal(charts.length, 4, p.all(".call .state").map((e) => e.textContent).join("；"));
    assert.equal(p.all(".chart img, .chart script").length, 0);
    assert.ok(charts[0].textContent.includes(evil) && charts[0].textContent.includes("分组是模型分的。"));
    assert.deepEqual(charts.map((c) => [...c.querySelectorAll(".strip, .bar-of, .plot-over, .plot-dots, .plot-tree, .heat")].length > 0), [true, true, true, true]);
    assert.equal(p.all(".plot-dots .spot").length, 35);
    assert.match(charts[3].textContent, /旧东西[^]*−129 GBdatasets/);
    // 减掉的程序不认得：有记号；起点和剩下的没有
    await until(() => p.all(".chart.design")[3].querySelectorAll(".rows .unsure").length === 1, "记号");
    // 每组里有什么，点得开
    assert.equal(p.all(".chart.design")[0].querySelectorAll(".members li").length > 20, true);
    // 每张都有等价的表
    for (const c of charts) assert.ok(c.querySelectorAll('[role="table"] [role="row"], .heat tbody tr').length >= 2);
    p.click(p.all(".plot-tree .box-of.go")[0]);
    await until(() => p.revealed.length, "定位");
    assert.equal(p.revealed[0].path, `${disk.HOME}\\models\\llm-70b\\model.safetensors`);
    // 指着看：说出名字和数
    const spot = p.all(".plot-dots .spot")[0];
    spot.dispatchEvent(new p.window.MouseEvent("pointermove", { bubbles: true }));
    assert.match(p.all(".chart .tip").map((e) => e.textContent).join(), /model\.safetensors {2}131 GB/);
  },
  async "指着图表里的一项，主图上跟着亮：停一下才亮，移开就灭；行、格子、柱子、合成的一类都带着来历"() {
    const p = await open("claude", { tools: { ...tools(), ...disk.tools } });
    const D = disk.HOME;
    const panels = [
      { mark: "strip", title: "用途", data: [{ from: "total", name: "训练", paths: [`${D}\\runs`, `${D}\\envs`] }, { from: "total", path: `${D}\\datasets` }], rest_of: "" },
      { mark: "heat", title: "哪类", data: [{ from: "children" }], columns: "kinds" },
      { mark: "histogram", title: "多大", data: [{ from: "sizes" }] },
      { mark: "waterfall", title: "剩多少", data: [{ from: "total", name: "现在" }, { from: "cleanup", minus: true }] },
    ];
    fake.answer = ({ turn }) => (turn < 2 ? { calls: [turn ? { name: "chart", args: { kind: "age", scan_id: "s1" } } : { name: "design_chart", args: { scan_id: "s1", title: "这个盘", panels } }] } : { text: `看 \`${D}\\models\`。` });
    p.ask("画给我看");
    await p.idle();
    await until(() => p.all(".chart.design .unsure").length, "核对完，卡片重画过了");
    await p.settled(); // （记号分两批来，来一批卡片重画一次：全画完了再把各行抓在手里）
    const [strip, heat, sizes, left] = p.all(".chart.design .panel").sort((a, b) => a.style.order - b.style.order);
    const lit = async (e, what) => {
      p.hinted.length = 0;
      point(p, e);
      await until(() => p.hinted.length, what);
      return p.hinted.at(-1);
    };
    const row = (panel, words) => [...panel.querySelectorAll('[role="row"]')].find((r) => r.textContent.includes(words));
    assert.deepEqual(await lit(row(strip, "训练"), "一类"), { scan_id: "s1", paths: [`${D}\\runs`, `${D}\\envs`] });
    assert.deepEqual(await lit(strip.querySelectorAll(".strip > span")[1], "一段"), { scan_id: "s1", paths: [`${D}\\datasets`] });
    // 某个文件夹里的某一类：两样一起给。老程序一次只收一样：图正好放大在那个文件夹里，说「这一类」就够了，
    // 不然不亮（亮整个文件夹就多了）
    const look = (folder) => p.emit("context", { ...p.context, scan: { scan_id: "s1", folder, selected: "", filter: "" } });
    const cell = heat.querySelector("tbody td");
    assert.deepEqual(await lit(cell, "一格"), { scan_id: "s1", paths: [`${D}\\models`], class_id: "data" });
    point(p, p.all(".composer textarea")[0]);
    p.hint = (x) => { if (x?.paths && x.class_id) throw Object.assign(new Error("give one of paths, class_id and filter"), { code: "BAD_REQUEST" }); };
    look(`${D}\\models`);
    await lit(cell, "老程序");
    await until(() => p.hinted.length === 2, "换成一样再说");
    assert.deepEqual(p.hinted.at(-1), { scan_id: "s1", class_id: "data" });
    look(D);
    point(p, p.all(".composer textarea")[0]);
    p.hinted.length = 0;
    point(p, cell);
    await sleep(120);
    assert.deepEqual(p.hinted.filter(Boolean), []); // 记住了，不再试
    p.hint = null;
    assert.deepEqual(await lit(sizes.querySelectorAll(".slot")[4], "一柱"), { scan_id: "s1", filter: ">=1073741824b;<10737418240b" });
    assert.deepEqual(await lit(row(left, "torch21"), "减掉的一步"), { scan_id: "s1", paths: [`${D}\\envs\\torch21`] });
    assert.match((await lit(p.all(".chart.age .rows .on, .chart.age [data-i='1']")[0], "多久没改")).filter, /^m<=259\d{3}min;m>43\d{3}min$/);
    assert.deepEqual(await lit(p.all(".md .path")[0], "正文里的路径"), { scan_id: "s1", paths: [`${D}\\models`] });
    // 其余、起点不在哪一处：灭；快速划过的不亮；移开就灭，只说一次
    p.hinted.length = 0;
    point(p, row(strip, "其余"));
    assert.deepEqual(p.hinted, [null]);
    for (const r of strip.querySelectorAll('[role="row"].go')) point(p, r);
    point(p, row(left, "现在"));
    await eventually(() => p.hinted.length);
    await sleep(120);
    assert.deepEqual(p.hinted, [null]);
    // 当前画面里看不到：写「点一下过去」；柱子点不了，不这样写
    p.hint = (x) => ({ shown: 0, nearest: 0, outside: x?.paths?.length ?? 0 });
    // 就在旁边画着的文件夹里，还是一块都没亮：是太小了；不在里面的，才是「现在的画面里没有」
    const tip = () => p.text(".tip.away:not([hidden])");
    await lit(row(strip, "datasets"), "一个文件夹");
    await until(() => tip() === "太小，图上没有单独画出来，点一下过去", "太小");
    await lit(sizes.querySelectorAll(".slot")[4], "一柱");
    await until(() => tip() === "现在的画面里没有它", "过滤式");
    look(`${D}\\envs\\torch21`);
    await lit(row(strip, "训练"), "一类");
    await until(() => p.text(".tip.away:not([hidden])"), "提示");
    assert.equal(p.text(".tip.away"), "现在的画面里没有它");
    await lit(row(strip, "datasets"), "一个文件夹");
    await until(() => /点一下过去/.test(p.text(".tip.away")), "能点的");
    // 扫描已经关了：什么也不说
    p.hint = () => ({ shown: 0, why: "not_now" });
    await lit(row(strip, "训练"), "一类");
    await eventually(() => p.all(".tip.away")[0].hidden);
    assert.ok(p.all(".tip.away")[0].hidden);
    // 旁边显示的是别的扫描：说一声
    p.hint = () => ({ shown: 0, why: "not_here" });
    await lit(row(strip, "datasets"), "一个文件夹");
    await until(() => /没有显示这次扫描，点一下过去/.test(p.text(".tip.away:not([hidden])")), "别的扫描");
    p.hint = null;
    look(D);
    // 反过来：主图上选中的，图表里它那一行亮；别的扫描里的不算
    const mine = () => p.all(".chart .mine[role=row]").map((e) => e.querySelector(".word, .path").textContent);
    const at = (selected, scan_id = "s1") => p.emit("context", { ...p.context, scan: { scan_id, folder: D, selected, filter: "" } });
    at(`${D}\\envs\\torch21\\site-packages.bin`);
    assert.deepEqual(mine(), ["训练", "envs\\torch21"]);
    at(`${D}\\runs`, "s9");
    assert.deepEqual(mine(), []);
    at("");
    assert.deepEqual(mine(), []);
    // 老版本的程序没有这个接口：照旧能用
    delete p.window.sk.view.hover;
    p.hinted.length = 0;
    point(p, row(strip, "训练"));
    await sleep(120);
    assert.deepEqual(p.hinted, []);
  },
  async "容量条、大小分布、日历、流向：都有等价的表，点名字能定位，能清理的有记号"() {
    const p = await open("claude", { tools: { ...tools(), ...disk.tools } });
    const evil = "<img src=x onerror=alert()>";
    const D = disk.HOME;
    const panels = [
      { mark: "capacity", data: [{ from: "total", path: `${D}\\models` }, { from: "total", path: `${D}\\datasets`, name: evil, minus: true }] },
      { mark: "histogram", data: [{ from: "sizes" }], notes: [{ at: "10–100 GB", text: evil }] },
      { mark: "calendar", data: [{ from: "months" }] },
      { mark: "flow", data: [{ from: "total", name: evil, paths: [`${D}\\runs`, `${D}\\envs`] }, { from: "total", path: `${D}\\models` }] },
    ];
    fake.answer = ({ turn }) => (turn ? { text: "看图。" } : { calls: [{ name: "design_chart", args: { scan_id: "s1", title: "这个盘", panels } }] });
    p.ask("画给我看");
    await p.idle();
    assert.equal(p.all(".chart.design .panel").length, 4, p.all(".call .state").map((e) => e.textContent).join());
    assert.equal(p.all(".chart img, .chart script").length, 0);
    // 两列高矮差不多，窄的时候照原来的次序：页面里的先后可以不同，写着的次序不变
    const [room, sizes, months, flow] = p.all(".chart.design .panel").sort((a, b) => a.style.order - b.style.order);
    assert.equal(p.all(".chart.design .lane").length, 2);
    assert.match(room.textContent, /共 1000 GB[^]*还空着的380 GB38%[^]*模型标出来的这几项都清掉的话，空着的大约是 509 GB。能不能清，要你自己看/);
    await until(() => p.all(".chart.design .panel").find((e) => e.style.order === "0").querySelectorAll(".rows .unsure").length === 1, "只有能清理的那一行有记号");
    assert.match(sizes.textContent, /100 GB 以上[^]*131 GB/);
    assert.deepEqual([months.querySelectorAll("tbody tr").length, months.querySelectorAll("tbody td[data-i]").length], [3, 36]);
    assert.match(months.querySelector('[aria-label^="2026-02"]').getAttribute("aria-label"), /140 GB|GB$/);
    // 流向：左边每一行、右边每一类都写着大小；起了名字的，下面写着真的是哪几个
    assert.match(flow.textContent, /runs、envs/);
    assert.ok(flow.querySelectorAll(".band").length >= 3 && flow.querySelectorAll(".heat tbody tr").length === 2);
    p.click(p.all(".plot-flow .path")[0]);
    await until(() => p.revealed.length, "定位");
    assert.equal(p.revealed[0].path, `${D}\\models`);
  },
  async "放得比引用的多：卡片上写明；连着说不以后没有问的，不写成「你没让」"() {
    let code = null;
    const p = await open("claude", { tools: { ...tools(), stage_for_deletion: { run: (a) => (code ? Object.assign(new Error("The user was NOT asked about this"), { code }) : { added: a.paths.length, merged: 0, refused: [] }) } } });
    p.emit("quote", { scan_id: "s1", items: [{ path: "C:\\data\\a", kind: "dir", size_on_disk: 5 }], total: 1 });
    fake.answer = ({ turn }) => (turn ? { text: "好" } : { calls: [{ name: "stage_for_deletion", args: { scan_id: "s1", paths: ["C:\\data\\a\\x", "C:\\data\\Documents"] } }] });
    p.ask("把这个放进删除篮");
    await p.idle();
    assert.match(p.text(".card"), /其中 1 项不在你引用的里面。/);
    p.ask("再放一次"); // 没有引用的问题，不说这个
    await p.idle();
    assert.equal(p.text(".card").match(/不在你引用的里面/g).length, 1);
    code = "NOT_ASKED_NOW";
    p.ask("还是放吧");
    await p.idle();
    assert.match(p.all(".call .state").at(-1).textContent, /^这会儿没有问你$/);
    assert.match(p.all(".card").at(-1).textContent, /这会儿没有问你，也没有放。想放的话，自己在图上放进删除篮/);
    assert.match(JSON.stringify(fake.chats().at(-1).body), /NOT asked about this Say so, and don't say that they declined/);
  },
  async "上下文长度：填得到模型自己的上限，不被 Ollama 现在载入的长度卡住；写明各要多少，超过显存会怎样，不拦"() {
    fake.models.push({ name: "fake:long", size: 34.4 * 2 ** 30, params: "35B", serving: 32768, most: 1048576, capabilities: ["completion", "tools", "thinking"] });
    // 显卡 24 GB：上次载入时只放下了一部分
    fake.loaded = [{ name: "fake:long", model: "fake:long", size: 37 * 2 ** 30, size_vram: 22 * 2 ** 30, context_length: 32768 }];
    const p = await open("ollama", { settings: { models: { ollama: "fake:long" } } });
    p.click("设置");
    await until(() => p.text(".page").includes("模型最多"), "模型的选项");
    const text = () => p.text(".page").replace(/\s+/g, " ");
    assert.match(text(), /一次最多看 32\.8k[^]*模型最多 1M。[^]*Ollama 现在按 32\.8k 载入；这里可以设得更长/);
    assert.match(text(), /加上模型本身的 34\.4 GB，一共大约 37\.0 GB。你的显卡上次大约放下了 22\.0 GB，光是模型就放不下/);
    assert.match(text(), /上下文各要多少：32k 约 2\.6 GB、128k 约 10\.4 GB、256k 约 20\.8 GB/);
    const box = p.all('input[aria-label="上下文长度（token）"]')[0];
    assert.equal(box.getAttribute("max"), "1048576");
    box.value = "262144";
    box.dispatchEvent(new p.window.Event("change", { bubbles: true }));
    await until(() => text().includes("一次最多看 262k"), "填了就算");
    assert.match(text(), /这么长的上下文大约要 20\.8 GB/);
    fake.answer = () => ({ text: "好" });
    p.click("回到对话");
    p.ask("在吗");
    await p.idle();
    assert.equal(fake.chats().at(-1).body.options.num_ctx, 262144);
  },
  async "边答边变：在读多少、每秒多少、占了多少上下文，三个阶段都在动；点开看成分；答完写明读了写了，每一步都看得到"() {
    const p = await open("claude", { tools: { ...tools(), ...disk.tools, describe: { run: (a) => sleep(700).then(() => disk.tools.describe.run(a)) } } });
    const seen = { now: new Set(), think: new Set(), ring: new Set() };
    const watch = setInterval(() => {
      const now = p.all(".live:not([hidden])").at(-1)?.textContent;
      if (now) seen.now.add(now);
      const think = p.all(".thinking .speed").at(-1)?.textContent;
      if (think) seen.think.add(think);
      seen.ring.add(p.text(".gauge .num"));
    }, 60);
    const long = "想一想这里面都是些什么。".repeat(12);
    fake.answer = async ({ turn }) => (await sleep(700), turn ? { pause: 50, text: "看完了，主要是模型。".repeat(12) } : { pause: 50, thinking: long, calls: [{ name: "describe", args: { scan_id: "s1", path: disk.HOME } }] });
    p.ask("看看里面有什么，不用画图");
    await until(() => p.text(".gauge .num") && seen.now.size, "开始动");
    p.click(p.all(".gauge")[0]); // 答到一半点开看成分
    await until(() => /查到的结果/.test(p.text(".fullness")), "成分里有查到的结果");
    await p.idle();
    clearInterval(watch);
    const all = [...seen.now].join("\n");
    assert.match(all, /在读 ≈[\d,]+ token/);
    assert.match(all, /在查/);
    assert.match(all, /在写 · 每秒约 [\d,]+ token · 写了约 \d+/);
    assert.ok(seen.think.size >= 3 && [...seen.think].some((x) => /每秒约 [\d,]+ token/.test(x)), [...seen.think].slice(0, 5).join(" | "));
    assert.ok(seen.ring.size >= 6, [...seen.ring].slice(0, 9).join(" | "));
    // 答完：不再动，写明读和写，点开看每一步
    assert.equal(p.all(".live:not([hidden])").length, 0);
    assert.match(p.text(".answer .end"), /2 步 · 读了 [\d,]+ token · 写了 [\d,]+ token · 平均每秒 [\d,.]+ token/);
    assert.equal(p.all(".steps").length, 0);
    p.click(p.all(".took").at(-1));
    assert.match(p.text(".steps"), /第 1 步读 [\d,]+[^]*写 [\d,]+[^]*第 2 步/);
    // 成分：各样加起来就是用掉的；一共是上限
    const { parts, tokens, limit, reserve } = p.host.store.get(`chat/${p.host.store.get("open")}/0`).used;
    const sum = ["system", "tools", "question", "model", "summary"].reduce((n, k) => n + parts[k], 0) + Object.values(parts.results).reduce((n, x) => n + x, 0);
    assert.ok(Math.abs(sum - tokens) <= 1 && tokens < limit && reserve > 0, `${sum} ${tokens}`);
    for (const x of ["系统说明", "工具的说明", "你的问题", "查到的结果", "看一处", "模型想的和写的", "给回答留的", "还剩"]) assert.ok(p.text(".fullness").includes(x), x);
    p.click(p.all(".gauge")[0]);
    assert.ok(p.all(".fullness")[0].hidden);
  },
  async "图跟着话走：写一段、画一张、再写一段，次序照旧；超过四小张的分成几张卡片"() {
    const p = await open("claude", { tools: { ...tools(), ...disk.tools } });
    const draw = (title, panels) => [{ name: "design_chart", args: { scan_id: "s1", title, panels } }];
    const kinds = [{ mark: "bars", data: [{ from: "kinds" }] }];
    const five = [["models", "strip"], ["runs", "strip"], ["envs", "bars"], ["datasets", "bars"], ["", "histogram"]].map(([x, mark]) => ({ mark, title: `里面是什么 ${x}`, data: [mark === "histogram" ? { from: "ages" } : { from: "children", path: `${disk.HOME}\\${x}` }] }));
    fake.answer = ({ turn }) => [{ text: "先看是哪些文件。", calls: draw("各是哪类", kinds) }, { text: "再看每个文件夹。", calls: draw("一个一个看", five) }, { text: "总的来说，模型占得最多。" }][turn];
    p.ask("看看都有哪些文件，画给我");
    await p.idle();
    await until(() => p.all(".chart.design").length === 3, "三张卡片");
    const flow = p.text(".log");
    const at = ["先看是哪些文件。", "各是哪类", "再看每个文件夹。", "一个一个看 1/2", "一个一个看 2/2", "总的来说"].map((x) => flow.replace(/\s+/g, " ").indexOf(x));
    assert.ok(at.every((x, i) => x >= 0 && (!i || x > at[i - 1])), at.join());
    assert.deepEqual(p.all(".chart.design").map((c) => c.querySelectorAll(".panel").length), [1, 4, 1]);
  },
  async "算一算、估的数、正文里的数：图放到正文写着它的地方；估的一眼看得出；没核对上的数旁边有记号"() {
    const p = await open("claude", { tools: { ...tools(), ...disk.tools } });
    const D = disk.HOME;
    const sums = { name: "calc", args: { scan_id: "s1", formulas: [`剩下 = size('${D}') - size('${D}\\\\envs')`, "两份 = 40 GB"] } };
    const chart = { name: "design_chart", args: { scan_id: "s1", title: "envs 和重复的 40 GB", panels: [{ mark: "bars", data: [{ from: "total", path: `${D}\\envs` }, { from: "calc", name: "重复的", formula: "两份", why: "模型常存两份" }] }] } };
    fake.answer = ({ turn }) => [{ calls: [sums] }, { calls: [chart] }, { text: "清掉 envs 还剩 503 GB。\n\n![envs 和重复的 40 GB](chart)\n\n重复的大约 40 GB，别的 77.7 GB 是我随口说的。" }][turn];
    p.ask("envs 有多大，画给我");
    await p.idle();
    await until(() => p.all(".md .unsure.number").length >= 2, "记号");
    // 算式那一步写着算了什么；结果由程序算，估的写明是估的
    assert.match(p.text(".call"), /算一算 · 剩下 · 两份/);
    const said = p.host.store.get(`chat/${p.host.store.get("open")}/0`).messages.find((m) => m.calc);
    assert.match(said.text, /"name":"剩下","is":"503 GB"\}.*"name":"两份","is":"40\.0 GB","estimate"/);
    // 图在正文那一行的位置上，调用底下不再有一张
    assert.equal(p.all(".chart.design").length, 1, p.text(".log"));
    assert.ok(p.all(".md .slot .chart.design").length === 1);
    assert.match(p.text(".md"), /还剩 503 GB。[^]*扫描 34\.0 GB，另有估的约 40\.0 GB[^]*重复的大约/);
    // 标题里估的数加「约」和记号；那一行写明凭什么估；条是斜纹的
    assert.match(p.text(".chart.design figcaption .strong"), /envs 和重复的约 40 GB≈/);
    assert.match(p.text(".chart.design"), /约 40\.0 GB（模型估的）[^]*凭什么估：模型常存两份/);
    assert.equal(p.all(".chart.design .bar-of.est").length, 1);
    // 正文：算过的不动，估的「≈」，没影的「?」
    assert.deepEqual(p.all(".md .unsure.number").filter((e) => !e.closest(".chart")).map((e) => [e.parentNode.textContent, e.textContent]), [["40 GB≈", "≈"], ["77.7 GB?", "?"]]);
    assert.match(p.text(".answer .foot"), /带「\?」的数是模型自己写的/);
    // 指着估的那一行：主图上没有它，如实说，也不去亮别的
    p.hinted.length = 0;
    point(p, [...p.all('.chart.design [role="row"]')].find((r) => r.textContent.includes("重复的")));
    await until(() => p.text(".tip.away:not([hidden])") === "这是估的，图上没有", "说明");
    assert.deepEqual(p.hinted.filter(Boolean), []);
  },
  async "打不开：读不出存着的东西时说清楚、能再试，什么都不往回写；加载画面不会一直挂着"() {
    const [said, wrote] = [[], []];
    const store = { get: async (k) => { if (k === "chats") throw new Error("disk I/O error"); }, set: async (k) => void wrote.push(k), delete: async (k) => void wrote.push(k), keys: async () => [] };
    const api = { store, busy: { set: async (x) => void said.push(x.text), done: async () => void said.push(null) }, has: () => true, ready: async () => void said.push("ready") };
    await assert.rejects(open("claude", { sk: api }), /disk I\/O error/);
    const { document } = globalThis.window;
    assert.match(document.body.textContent, /AI 助手没能打开disk I\/O error存着的对话和设置都没有动。再试一次/);
    assert.equal(document.querySelectorAll("textarea").length, 0);
    assert.deepEqual(said, ["在读对话", null, "ready"]);
    await sleep(300);
    assert.deepEqual(wrote, []);
  },
  async "上次的对话坏了：开一个新的，说一声；别的对话照样打得开，坏的那个不动它"() {
    const said = [];
    const store = { settings: settings("claude"), open: "bad", chats: [{ id: "bad", title: "坏的", created: 1, updated: 2, pieces: 1 }, { id: "good", title: "好的", created: 1, updated: 1, pieces: 1 }], "chat/bad/0": { messages: 5 }, "chat/good/0": { messages: [{ role: "user", text: "以前问的" }] } };
    const p = await open("claude", { store, sk: { ready: async () => void said.push("ready") } });
    assert.deepEqual(said, ["ready"]);
    assert.match(p.text(), /上次的对话读不出来/);
    fake.answer = () => ({ text: "没事" });
    p.ask("还好吗");
    await p.idle();
    assert.match(p.text(".log"), /没事/);
    await until(() => p.host.store.get("chats").length === 3, "存下新的");
    assert.deepEqual(p.host.store.get("chat/bad/0"), { messages: 5 });
  },
  async "算式里有重复的、说不清的：那一步底下直接写着；问得没完没了时停下来，回答下面写明"() {
    const p = await open("claude", { tools: { ...tools(), ...disk.tools } });
    const D = disk.HOME.replaceAll("\\", "\\\\");
    const formulas = [`一起 = size('${D}\\\\envs', '${D}\\\\envs\\\\torch21')`, `平均的 = avg(size('${D}\\\\envs')) + size('${D}\\\\envs')`, `单独 = size('${D}\\\\envs')`];
    fake.answer = ({ turn }) => [{ calls: [{ name: "calc", args: { scan_id: "s1", formulas } }] }, { text: "envs 一共 34.0 GB，那样加是 68.0 GB。" }][turn];
    p.ask("envs 有多大");
    await p.idle();
    // 不用展开就看得到；没有话要说的那一条不写
    assert.equal(p.text(".log .card"), "一起：torch21 在 envs 里面，只算了一次平均的：可能多算或少算，说不清");
    // 正文里说不清的那个数也有记号，鼠标停上去写着为什么
    assert.deepEqual(p.all(".md .unsure.number").map((e) => [e.textContent, e.title || e.getAttribute("aria-label")]), [["≈", "这个合计可能多算或少算，说不清"]]);
    assert.doesNotMatch(p.text(".log"), /到了上限/);
    // 一次问 80 条、每条十二个算式，个个不同
    let n = 0;
    fake.answer = ({ turn }) => (turn ? { text: "好了。" } : { calls: Array.from({ length: 80 }, () => ({ name: "calc", args: { scan_id: "s1", formulas: Array.from({ length: 12 }, () => `x${++n} = size('>${n}kb in ${D}') / size('>${n}mb in ${D}')`) } })) });
    p.ask("全部算一遍");
    await p.idle();
    await until(() => /问 SpaceKnife 的次数或画的图到了上限，后面的没有再做/.test(p.text(".log")), "到了上限的说明");
  },
  async "进度：读对话、读上下文、回答时告诉程序在做什么，完了就说完了；程序的「停下」停得住；老程序没有这个接口也照常"() {
    const said = [];
    const api = { busy: { set: async (x) => void said.push(x), done: async () => void said.push(null) }, has: (x) => x === "busy.set", ready: async () => void said.push("ready") };
    const p = await open("claude", { sk: api });
    // 打开：先说在读对话，能看了就说好了
    assert.deepEqual([said[0].text, said.filter((x) => x === "ready").length], ["在读对话", 1]);
    assert.equal(said.filter((x) => x !== "ready").at(-1), null);
    said.length = 0;
    fake.answer = async () => (await sleep(700), { pause: 60, text: "慢慢说。".repeat(12) });
    p.ask("说点什么");
    await p.idle();
    const texts = said.map((x) => x && `${x.text}${x.show ? "（只在图标上）" : ""}`);
    assert.deepEqual(texts.filter((x) => /压缩/.test(x)), []);
    assert.ok(texts.some((x) => /^在读 ≈[\d,]+ token$/.test(x)), texts.join("、"));
    assert.deepEqual(texts.slice(-2), ["在回答", null]);
    assert.ok(!texts.some((x) => /只在图标上/.test(x ?? "")), "只在图标上说的，面板最下面那一行不会出来");
    assert.ok(said.filter(Boolean).every((x) => x.stop && (x.detail === "claude-test-5" || x.text === "在连模型服务") && x.text.length <= 80), JSON.stringify(said));
    assert.ok(texts.every((x, i) => !i || x !== texts[i - 1]), texts.join("、")); // 没变的不重复说
    // 按程序那条上的「停下」
    fake.answer = () => ({ text: "说", endless: true });
    p.ask("再说");
    await until(() => p.text(".log").includes("再说一句"), "在答");
    p.emit("stop");
    await p.idle();
    assert.match(p.text(".log"), /你停下了它/);
    assert.equal(said.at(-1), null);
    // 它自己出错，回答照样走
    api.busy.set = async () => { throw new Error("no"); };
    fake.answer = () => ({ text: "没事" });
    p.ask("还好吗");
    await p.idle();
    assert.match(p.text(".log"), /没事/);
  },
  async "引用很多项：收成一枚，点开看，能一起去掉"() {
    const p = await open("openai");
    p.emit("quote", { scan_id: "s1", items: Array.from({ length: 120 }, (_, i) => ({ path: `C:\\data\\f${i}`, kind: "dir", size_on_disk: 2 ** 30 })), total: 150 });
    assert.match(p.text(".composer .quoted"), /^引用了 150 项≥ 100 GB$/);
    p.click(p.all(".composer .quote .go")[0]);
    assert.equal(p.all(".composer .quotes.all .quote").length, 100);
    assert.match(p.text(".composer .quotes.all"), /还有 50 项太多，没有列出来/);
    p.click("都不引用");
    assert.equal(p.all(".composer .quote").length, 0);
    p.ask("在吗");
    await p.idle();
    assert.ok(!words(fake.chats()[0]).includes("<quoted"));
  },
  async "「不带位置」马上存下来；存不下时说出来"() {
    const p = await open("claude", { scan: { ...scan, folder: "C:\\data\\离婚协议" } });
    p.click("提问时不带位置");
    await until(() => p.host.store.get("settings").without === true, "存下来");
    p.click("提问时带上位置");
    await until(() => p.host.store.get("settings").without === false, "带上也存下来");
    const set = p.host.sk.store.set;
    p.host.sk.store.set = async (k, v) => (k === "settings" ? Promise.reject(new Error("disk full")) : set(k, v));
    p.click("提问时不带位置");
    await until(() => /「不带位置」没能存下来，关掉面板再打开又会带上：disk full/.test(p.text(".notices")), "说没存下");
  },
  async "存过「不带位置」：重新打开面板，第一个问题就不带；把以前带着位置问的改了再问，也不带"() {
    const at = { folder: "C:\\data\\离婚协议", selected: "C:\\data\\离婚协议\\草稿.docx", filter: "律师" };
    const messages = [{ id: "q", role: "user", at: 1, text: "以前问的", view: { scan_id: "s1", ...at } }, { id: "a", role: "assistant", at: 2, by: { service: "claude", model: "claude-test-5" }, parts: [{ type: "text", text: "答" }], stop: "end" }];
    const store = { settings: settings("claude", { without: true }), open: "c1", chats: [{ id: "c1", title: "以前", named: false, created: 1, updated: 2, pieces: 1, bytes: 100 }], "chat/c1/0": { summary: null, messages } };
    const p = await open("claude", { scan: { ...scan, ...at }, store });
    const leaks = () => ["离婚协议", "草稿", "律师"].filter((x) => JSON.stringify(fake.requests.map((r) => r.body)).includes(x));
    assert.ok(p.button("提问时带上位置"), "一打开就是不带");
    p.click("改了再问");
    p.all(".editing textarea")[0].value = "改过的问题";
    p.click(p.all(".editing .primary")[0]);
    await until(() => fake.chats().length === 1 && !p.busy(), "改了再问");
    assert.deepEqual(leaks(), []);
    p.click("新对话");
    p.ask("再问一个");
    await until(() => fake.chats().length === 2 && !p.busy(), "再问");
    assert.deepEqual(leaks(), []);
  },
  async "用户正忙时没有切：卡片上点「切过去」才切，用的是同样的参数"() {
    const p = await open("claude");
    const args = { path: "C:\\data\\a", visual: "flame", highlight: ["C:\\data\\a\\x"] };
    p.host.tools.show = { run: () => Object.assign(new Error("busy"), { code: "NOT_NOW" }) };
    fake.answer = ({ turn }) => (turn ? { text: "看那边。" } : { calls: [{ name: "show", args }] });
    p.ask("在哪");
    await until(() => p.button("切过去") && !p.busy(), "卡片");
    assert.match(p.text(".call"), /切换视图 · 火焰图 · C:\\data\\a · 标出 1 项/);
    const again = [];
    p.host.tools.show = { run: (a) => (again.push(a), Object.assign(new Error("no tab"), { code: "x" })) };
    p.click("切过去");
    await until(() => /没能切过去：no tab/.test(p.text(".notices")), "说为什么");
    assert.ok(p.button("切过去"));
    p.host.tools.show = { run: (a) => (again.push(a), { done: ["path"], not_done: [], on_screen: {} }) };
    p.click("切过去");
    await until(() => !p.button("切过去"), "切了");
    assert.deepEqual(again, [args, args]);
    p.click("设置");
    await until(() => /让它切换视图/.test(p.text(".page")), "设置");
  },
  async "问题先存好再去问：刚问完就关掉面板也不丢"() {
    const p = await open("claude");
    let kept = null;
    fake.answer = () => ((kept ??= JSON.stringify([...p.host.store.values()])), { text: "好" });
    const set = p.host.sk.store.set;
    p.host.sk.store.set = async (k, v) => (await sleep(80), set(k, v)); // 慢一点的磁盘
    p.ask("要紧的问题");
    await until(() => !p.busy() && kept, "答完");
    assert.ok(kept.includes("要紧的问题"), "发请求的时候，问题已经存下来了");
  },
  async "放进去以后能从卡片上取出来：模型怎么写路径都行；没取成的照实说还在"() {
    const p = await open("claude");
    let basket = ["C:\\data\\a", "C:\\data\\b", "C:\\data\\用户自己放的"];
    const inside = () => ({ items: basket.map((path) => ({ path, mine: !path.includes("用户") })) });
    const stuck = new Set(["C:\\data\\b"]); // 程序没能取出来的
    let asked = null;
    p.host.tools.deletion_basket = { run: inside };
    p.host.tools.unstage_own = {
      run: ({ paths }) => {
        asked = paths;
        const out = basket.filter((x) => paths.includes(x) && !stuck.has(x));
        basket = basket.filter((x) => !out.includes(x));
        return { taken_out: out, basket: inside() };
      },
    };
    fake.answer = ({ turn }) => (turn ? { text: "放好了。" } : { calls: [{ name: "stage_for_deletion", args: { scan_id: "s1", paths: ["c:/DATA/a/", "C:/data/b"] } }] });
    p.ask("放进删除篮");
    await until(() => p.button("取出来") && !p.busy(), "卡片");
    p.click("取出来");
    await until(() => /取出来了 1 项，不在删除篮里了/.test(p.text(".card")), "写明了");
    assert.deepEqual(asked, ["C:\\data\\a", "C:\\data\\b"]); // 用程序自己的写法去取
    assert.match(p.text(".card"), /还有 1 项没能取出来，仍在删除篮里/);
    stuck.clear();
    p.click("取出来");
    await until(() => /取出来了 2 项/.test(p.text(".card")) && !p.button("取出来"), "再取一次");
    assert.deepEqual(basket, ["C:\\data\\用户自己放的"]);
    await until(() => JSON.stringify([...p.host.store.values()]).includes('"left":[]'), "存下来");
  },
  async "用户文件夹写成 ~，模型写的是完整的路径：放进去、取出来、放到一半停下，说的都是实情"() {
    // 照程序的样子：两种写法都收，答的时候一律写成 ~
    const HOME = "C:\\Users\\lenny";
    const full = (p) => p.replace(/^~/, HOME).replace(/\\+/g, "\\"); // （写成两个反斜杠的也收）
    const told = (p) => (p.startsWith(HOME) ? `~${p.slice(HOME.length)}` : p);
    let basket = [{ path: `${HOME}\\Pictures`, mine: false }];
    const inside = () => ({ items: basket.map((i) => ({ ...i, path: told(i.path) })) });
    const p = await open("claude");
    Object.assign(p.host.tools, {
      describe: { run: ({ path }) => ({ path: told(full(path)), kind: "dir", size_on_disk: 5 }) },
      deletion_basket: { run: inside },
      stage_for_deletion: { run: ({ paths }) => ((basket = [...basket, ...paths.map((x) => ({ path: full(x), mine: true }))]), { added: paths.length, merged: 0, refused: [], basket: inside() }) },
      unstage_own: {
        run: ({ paths }) => {
          const is = (i) => paths.some((x) => full(x) === i.path);
          const out = basket.filter((i) => i.mine && is(i));
          basket = basket.filter((i) => !out.includes(i));
          return { taken_out: out.map((i) => told(i.path)), not_yours: basket.filter(is).map((i) => told(i.path)), not_there: paths.filter((x) => ![...out, ...basket].some((i) => full(x) === i.path)).map((x) => told(full(x))), basket: inside() };
        },
      },
    });
    const old = `${HOME}\\Downloads\\old`;
    fake.answer = ({ turn }) => (turn ? { text: "放好了。" } : { calls: [{ name: "stage_for_deletion", args: { scan_id: "s1", paths: [old] } }] });
    p.ask(`把 ${old} 放进删除篮`);
    await until(() => p.button("取出来") && !p.busy(), "卡片");
    assert.match(p.text(".card"), /放进删除篮 1 项.*~\\Downloads\\old/s); // 写的是程序的写法
    p.click("取出来");
    await until(() => /取出来了 1 项，不在删除篮里了/.test(p.text(".card")), "取出来了");
    assert.deepEqual(basket.map((i) => i.path), [`${HOME}\\Pictures`]); // 真的取出来了，用户自己放的不动

    // 以前存下来的卡片：里面还是模型写的那种。之后又并进了大文件夹的，要说大的还在
    basket.push({ path: `${HOME}\\Downloads`, mine: true });
    p.ask("再放一次");
    await until(() => p.all(".card").length === 2 && p.button("取出来") && !p.busy(), "第二张卡片");
    basket = basket.filter((i) => i.path !== old); // （程序把小的并进大的）
    p.click(p.all("button").filter((b) => b.textContent === "取出来").at(-1));
    await until(() => /装着它的文件夹还在删除篮里/.test(p.all(".card").at(-1).textContent), "说大的还在");
    assert.doesNotMatch(p.all(".card").at(-1).textContent, /删除篮里没有它放的/);

    // 放到一半点停下：其实已经放进去了，不能说没有放
    basket = [];
    p.host.tools.stage_for_deletion = { run: ({ paths }, signal) => ((basket = paths.map((x) => ({ path: full(x), mine: true }))), new Promise((_, no) => signal?.addEventListener("abort", () => no(signal.reason)))) };
    p.ask("第三次");
    await until(() => basket.length && p.button("停下"), "在放");
    p.click("停下");
    await p.idle();
    await until(() => /可能已经放进删除篮/.test(p.all(".card").at(-1).textContent), "说可能放进去了");
    await sleep(2300); // （两秒后再看一眼删除篮才下结论）
    assert.match(p.all(".card").at(-1).textContent, /可能已经放进删除篮/);
    p.click(p.all("button").filter((b) => b.textContent === "取出来").at(-1));
    await until(() => /取出来了 1 项/.test(p.all(".card").at(-1).textContent) && !basket.length, "取得出来");

    // 反斜杠写成两个的（AI-104）：放到一半停下，一样不能说没有放
    fake.answer = ({ turn }) => (turn ? { text: "放好了。" } : { calls: [{ name: "stage_for_deletion", args: { scan_id: "s1", paths: [old.replaceAll("\\", "\\\\")] } }] });
    p.ask("第四次");
    await until(() => basket.length && p.button("停下"), "在放");
    p.click("停下");
    await p.idle();
    await sleep(2300);
    assert.match(p.all(".card").at(-1).textContent, /可能已经放进删除篮/);
  },
  async "图：点一行就定位，方向键走得动，名字里的怪字写出来"() {
    const p = await open("claude");
    p.host.tools.list_children = { run: () => ({ folder: { path: "C:\\data", size_on_disk: 1000 }, total: 3, items: [["alpha", 600], ["cod\u202egpj.exe", 300], ["c", 100]].map(([name, size_on_disk]) => ({ name, path: `C:\\data\\${name}`, size_on_disk })) }) };
    fake.answer = ({ turn }) => (turn ? { text: "`alpha` 最大。" } : { calls: [{ name: "chart", args: { kind: "share", scan_id: "s1" } }] });
    p.ask("哪几项最大，不用画图");
    await until(() => p.all(".chart .path").length === 3 && p.text(".md").includes("alpha"), "图");
    assert.match(p.text(".chart"), /data 里各占多少1000 B.*alpha600 B60%.*u\{202e\}/s);
    assert.deepEqual(p.all(".strip > span").map((e) => e.style.cssText.includes("flex")), [true, true, true]);
    p.click(p.all(".chart .go")[1]);
    p.click(p.all(".md .path")[0]); // 答案里写的是短的
    assert.deepEqual(p.revealed.map((x) => x.path), ["C:\\data\\cod\u202egpj.exe", "C:\\data\\alpha"]);
    const stops = p.all(".chart .path");
    assert.deepEqual(stops.map((e) => e.getAttribute("tabindex")), ["0", "-1", "-1"]);
    stops[0].focus();
    stops[0].dispatchEvent(new p.window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    assert.equal(p.document.activeElement, stops[1]);
    // 存盘再打开，图还在
    await p.idle();
    assert.ok(JSON.stringify([...p.host.store.values()]).includes('"kind":"share"'));
  },
  async "型号的菜单：换一个，下一个问题就用它；Esc 关上"() {
    const p = await open("claude");
    await until(() => /Claude Test 5/.test(p.text(".model")), "好看的名字");
    p.click(p.all(".model")[0]);
    await until(() => p.all(".menu:not([hidden]) button").length === 3, "菜单");
    assert.deepEqual(p.all(".menu [aria-checked]").map((e) => e.getAttribute("aria-checked")), ["true", "false"]);
    p.document.activeElement.dispatchEvent(new p.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(p.all(".menu:not([hidden])").length, 0);
    p.click(p.all(".model")[0]);
    await until(() => p.all(".menu:not([hidden])").length, "又打开");
    p.click(p.all(".menu button")[1]);
    await until(() => p.host.store.get("settings").models.claude === "claude-old-4", "换了");
    p.ask("在吗");
    await until(() => fake.chats().length, "发出去");
    assert.equal(fake.chats()[0].body.model, "claude-old-4");
  },
  async "没有打开的扫描：给几个盘，点一下就去问"() {
    const p = await open("claude", { scan: null });
    assert.match(p.text(".empty"), /先在 SpaceKnife 里打开一次扫描/); // 没给「发起扫描」的权限：只有一句话
    p.host.tools.list_drives = { run: () => ({ drives: [{ path: "D:\\", label: "资料", total: 100, used: 40 }, { path: "E:\\", label: "", total: 0, used: 0 }] }) };
    p.emit("context", { language: "zh-CN", theme: "light", scan: null }); // 重画一遍
    await until(() => p.all(".drive").length === 1, "一个盘（没有大小的不列）");
    assert.match(p.text(".drive"), /扫描 D:\\ {2}资料40 B \/ 100 B/);
    p.click(p.all(".drive")[0]);
    await until(() => fake.chats().length, "发出去");
    const said = words(fake.chats()[0]).map((x) => x.text ?? "").join("");
    assert.match(said, /^扫描我选的这个盘，看看空间都用在哪。\n\n<view about="the drive the user picked[^>]*>\n\{"drive":"D:/);
    assert.match(p.text(".bubble"), /D:\\/);
  },
  async "没勾 Ollama 模型库的地址：说清楚，什么都不发；勾上以后自己去查大小"() {
    const p = await open("ollama");
    const library = p.host.at["ollama-library"];
    delete p.host.at["ollama-library"];
    p.click("设置");
    await until(() => p.all("input[placeholder='qwen3:8b']").length, "下载框");
    p.all("input[placeholder='qwen3:8b']")[0].value = "some:8b";
    p.click("下载…");
    await until(() => /那个地址还没有勾上/.test(p.text(".card")), "说了");
    assert.ok(p.button("开始下载") && !fake.requests.some((r) => r.path.includes("manifests")));
    p.click("去勾上…");
    assert.deepEqual(p.asked, ["ollama-library"]);
    p.host.at["ollama-library"] = library;
    p.emit("settings", {});
    await until(() => /要下载 .*GB/.test(p.text(".card")), "自己查到了");
    // 取消以后，再有设置变化也不去查
    p.click("取消");
    const before = fake.requests.filter((r) => r.path.includes("manifests")).length;
    p.emit("settings", {});
    await sleep(200);
    assert.equal(fake.requests.filter((r) => r.path.includes("manifests")).length, before);
  },
  async "答到一半勾掉了 Claude 的地址：说的是地址，不再发"() {
    const p = await open("claude");
    const { get } = p.host.sk.endpoints;
    fake.answer = ({ turn }) => (turn ? { text: "答完" } : { calls: [{ name: "describe", args: { scan_id: "s1" } }] });
    const { run } = p.host.tools.describe;
    p.host.tools.describe.run = (a) => (delete p.host.at.claude, run(a));
    p.ask("问");
    await until(() => /还没有同意发到 Claude/.test(p.text(".problem")), "说了");
    assert.equal(await get("claude"), null);
    assert.equal(fake.chats().length, 1);
    p.click("去勾上…");
    assert.deepEqual(p.asked, ["claude"]);
  },
  async "忘掉密钥以后再问：说没有密钥，什么都不发；填好了再试就行"() {
    const p = await open("claude");
    p.ask("第一个问题");
    await until(() => !p.busy() && p.text(".log").includes("好"), "答完");
    p.host.keys.clear();
    const before = fake.requests.length;
    p.ask("第二个问题");
    await until(() => /没有 Claude 的密钥/.test(p.text(".problem")), "说了");
    assert.match(p.text(".problem"), /什么都没有发过去/);
    assert.equal(fake.requests.length, before);
    p.click("去填密钥");
    assert.deepEqual(p.asked, ["claude-key"]);
    p.host.keys.add("claude-key");
    p.click("再试一次");
    await until(() => !p.busy() && fake.chats().length === 2, "再试");
    assert.ok(JSON.stringify(fake.chats()[1].body).includes("第二个问题"));
  },
  async "存盘存到一半的时候删，也不会回来"() {
    fake.answer = () => ({ text: "说", endless: true });
    const p = await open("openai");
    const set = p.host.sk.store.set;
    let writing = 0;
    p.host.sk.store.set = async (k, v) => {
      if (k.startsWith("chat")) writing++;
      await sleep(150); // 慢的磁盘
      return set(k, v);
    };
    p.ask("机密");
    await until(() => writing, "在存");
    p.click("全部对话");
    // 列表里还没有它（第一次存还没写完）：等它出现就删，这时回答停下又要再存一次
    await until(() => (p.click("回到对话"), p.click("全部对话"), p.button("删除")), "列表里有了");
    p.click("删除");
    p.click(p.all(".danger")[0]);
    await eventually(() => kept(p).join() === "0,0" && fake.dropped === fake.chats().length);
    await sleep(1200); // （再等等，看会不会回来）
    assert.deepEqual(kept(p), [0, 0]);
    assert.equal(fake.dropped, fake.chats().length); // 还没发出去就删了的，就不发了
  },
  async "在后台问着的：提示里停得掉，列表里也看得见、停得掉"() {
    fake.answer = () => ({ text: "说", endless: true });
    const p = await open("openai");
    p.ask("第一个问题");
    await until(() => p.text(".log").includes("再说一句"), "开始答");
    p.click("新对话");
    assert.match(p.text(".notices"), /另一个对话「第一个问题」还在问模型/);
    p.click("去看");
    await until(() => p.text(".question").includes("第一个问题"), "回到它");
    assert.ok(p.busy());
    p.click("新对话");
    p.click([...p.all(".notice button")].find((b) => b.textContent === "停下"));
    await until(() => fake.dropped === 1, "断开");
    await until(() => !p.text(".notices").includes("还在问"), "提示没有了");
    p.ask("第二个问题");
    await until(() => p.text(".log").includes("再说一句"), "开始答");
    p.click("全部对话");
    assert.match(p.text(".chats"), /还在问模型/);
    p.click(p.all(".chats [aria-label='停下']")[0]);
    await until(() => fake.dropped === 2, "断开");
    await until(() => !p.text(".chats").includes("还在问模型"), "列表跟着变");
  },
  async "下载的时候换了服务：还看得见、停得掉"() {
    const p = await open("ollama");
    await startDownload(p);
    await change(p, "claude");
    assert.ok(p.button("停下"), "设置页");
    p.click("回到对话");
    assert.match(p.text(".notices"), /在下载 some:8b/);
    p.click("去看");
    await until(() => p.button("停下"), "回到设置页");
    p.click("停下");
    await until(() => fake.dropped === 1, "断开");
    await until(() => p.text(".page").includes("停下了。下载了一部分的"), "说停下了");
    p.click("回到对话");
    assert.doesNotMatch(p.text(".notices"), /在下载/);
  },
  async "下载完：说好了，框还能再用"() {
    const p = await open("ollama");
    await startDownload(p);
    await until(() => p.toasts.length, "下载好了", 8000);
    await until(() => p.button("下载…"), "框");
    assert.match(p.text(".page"), /some:8b 下载好了/);
  },
  async "同一个 Ollama 里从本机的模型换到云端的：也提醒；问过以后不再提"() {
    await fake.close();
    fake = await startFake(() => ({ text: "好" }), { models: [{ name: "fake:tools", size: 5e9, capabilities: ["completion", "tools"] }, CLOUD] });
    const p = await open("ollama", { at: { ollama: `http://127.0.0.1:${fake.port}/` } });
    p.ask("本机的问题");
    await p.idle();
    assert.equal(p.text(".notices"), "");
    p.click("设置");
    await until(() => p.text(".models").includes(CLOUD.name), "模型");
    p.click([...p.all(".models button")].find((b) => b.textContent.includes(CLOUD.name)));
    await until(() => /转给 ollama\.com/.test(p.text(".access")), "地址下面的说明");
    clock.stop();
    p.click("回到对话");
    await until(() => /前面的内容.*Ollama 的云端（ollama\.com）/.test(p.text(".notices")), "提醒");
    // 提醒刚出来就按了回车：没来得及看，不算，先不发
    const n = fake.chats().length;
    p.ask("接着问");
    await until(() => p.button("发过去"), "让用户定");
    clock.go();
    assert.equal(fake.chats().length, n);
    p.click("发过去");
    await p.idle();
    assert.equal(fake.chats().length, n + 1);
    await until(() => !/前面的内容/.test(p.text(".notices") + p.text(".problem")), "问过了，不再提");
    p.ask("再问");
    await p.idle();
    assert.equal(fake.chats().length, n + 2);
  },
  async "换了去处，选「开新对话问」：只带这个问题，前面的留在原来的对话里"() {
    const p = await open("ollama");
    p.ask("本机的秘密");
    await p.idle();
    await change(p, "claude");
    p.click("回到对话");
    p.ask("在吗");
    await until(() => p.button("开新对话问"), "让用户定");
    p.click("开新对话问");
    await until(() => fake.chats().some((r) => r.path === "/v1/messages"), "发了");
    await p.idle();
    const sent = JSON.stringify(fake.chats().filter((r) => r.path === "/v1/messages").map((r) => r.body));
    assert.ok(sent.includes("在吗") && !sent.includes("秘密"));
    await until(() => p.host.store.get("chats").length === 2, "两个对话");
    p.click("全部对话");
    p.click([...p.all(".chats .open")].find((b) => b.textContent.includes("本机的秘密")));
    await until(() => p.text(".question").includes("本机的秘密"), "原来的对话");
    assert.ok(!p.text(".question").includes("在吗"));
  },
  async "换了去处，「重新回答」「压缩」也一样先让用户知道"() {
    const used = { tokens: 30_000, limit: 32_768, exact: true };
    const messages = [{ id: "q", role: "user", at: 1, text: "秘密" }, { id: "a", role: "assistant", at: 2, by: { service: "openai", model: "fake:tools" }, to: "openai 127.0.0.1:1", parts: [{ type: "text", text: "答" }], stop: "end" }];
    const store = { settings: settings("openai"), open: "c1", chats: [{ id: "c1", title: "问", named: false, created: 1, updated: 2, pieces: 1, bytes: 100 }], "chat/c1/0": { summary: null, used, to: "openai 127.0.0.1:1", messages } }; // 同一家，换了地址
    clock.stop();
    const p = await open("openai", { store });
    p.click("压缩");
    await until(() => /前面的内容也会发给/.test(p.text(".notices")), "说了");
    p.click("重新回答");
    await until(() => p.button("发过去"), "让用户定");
    clock.go();
    assert.deepEqual(fake.chats(), []);
    await sleep(800); // 看得见了
    p.click("发过去");
    await until(() => fake.chats().length === 1, "发了");
  },
  async "几行的问题：对话名是第一行；等着再试的时候改了地址也不直接发"() {
    const other = await startFake(() => ({ text: "好" }));
    fake.answer = () => ({ error: { status: 429, body: { error: { message: "slow down" } }, headers: { "retry-after": "1" } } });
    const p = await open("openai");
    p.ask("第一行\n第二行");
    await until(() => p.text(".foot").includes("秒后再试"), "在等");
    assert.equal(p.text("header h1"), "第一行");
    p.host.at.openai = `http://127.0.0.1:${other.port}/v1/`;
    p.emit("settings", {});
    await until(() => p.button("发过去"), "让用户定");
    assert.deepEqual(other.chats(), []);
    p.click("发过去");
    await p.idle();
    assert.equal(other.chats().length, 1);
  },
  async "没记着去处的旧对话：按最后一个回答的算，照样拦"() {
    const messages = [{ id: "q", role: "user", at: 1, text: "秘密" }, { id: "a", role: "assistant", at: 2, by: { service: "ollama", model: "fake:tools" }, to: "ollama 127.0.0.1:11434", parts: [{ type: "text", text: "答" }], stop: "end" }];
    const store = { settings: settings("openai"), open: "c1", chats: [{ id: "c1", title: "问", named: false, created: 1, updated: 2, pieces: 1, bytes: 100 }], "chat/c1/0": { summary: null, messages } };
    clock.stop();
    const p = await open("openai", { store });
    p.ask("在吗");
    await until(() => p.button("发过去"), "让用户定");
    assert.deepEqual(fake.chats(), []);
  },
  async "换了去处的提醒：没画出来的、闪了一下就没了的，都不算看过；画出来、摆了一会儿再问才发（AI-100）"() {
    const other = await startFake(() => ({ text: "好" }));
    fake.answer = () => ({ text: "好" });
    const p = await open("openai");
    p.ask("只给第一家看的话");
    await p.settled();
    // 画不画由测试说了算
    const frames = [];
    globalThis.requestAnimationFrame = (f) => frames.push(f);
    const paint = async () => (frames.splice(0).forEach((f) => f()), await sleep(20));
    const notice = () => /也会发给/.test(p.text(".notices"));
    const go = async (port, wanted) => {
      p.host.at.openai = `http://127.0.0.1:${port}/v1/`;
      p.emit("settings", {});
      await until(() => notice() === wanted, `提醒${wanted ? "在" : "不在"}`);
    };
    const asks = async (text) => {
      p.ask(text);
      await until(() => p.button("发过去") || other.chats().length, "有了下文");
    };
    // 一直没有画出来（页面藏着）
    await go(other.port, true);
    await sleep(900);
    await asks("第二句");
    assert.equal(other.chats().length, 0, "没画出来，也算看过了");
    // 闪了一下就换回去了：画的时候已经不在
    await go(fake.port, false);
    p.click("新对话");
    p.ask("又一句");
    await until(() => fake.chats().length > 1 && !p.busy(), "又答完");
    await go(other.port, true);
    await go(fake.port, false);
    await paint();
    await sleep(900);
    await go(other.port, true);
    await asks("第三句");
    assert.equal(other.chats().length, 0, "闪了一下，也算看过了");
    // 画出来了，摆了一会儿：照常发
    await go(fake.port, false);
    p.click("新对话");
    p.ask("再一句");
    await until(() => fake.chats().length > 2 && !p.busy(), "再答完");
    await go(other.port, true);
    await paint();
    await sleep(900);
    await asks("第四句");
    assert.equal(other.chats().length, 1, "看过了还不发");
    await other.close();
  },
  async "刚问完就关掉：再打开说没有收到回答，再试一次就接上"() {
    const store = { settings: settings("openai"), open: "c1", chats: [{ id: "c1", title: "问", named: false, created: 1, updated: 2, pieces: 1, bytes: 100 }], "chat/c1/0": { summary: null, messages: [{ id: "q", role: "user", at: 1, text: "在吗" }] } };
    const p = await open("openai", { store });
    assert.match(p.text(".problem"), /这个问题没有收到回答/);
    p.click("再试一次");
    await until(() => p.text(".log").includes("好"), "回答");
    await p.idle();
    assert.equal(p.all(".problem").length, 0);
    assert.equal(p.all(".answer").length, 1);
  },
  async "下载时固定在设置页最上面，下载完回到原处"() {
    const p = await open("ollama");
    await startDownload(p);
    assert.ok(p.all(".page > section")[0].contains(p.button("停下")));
    p.click("再看一次");
    await sleep(100);
    assert.ok(p.all(".page > section")[0].contains(p.button("停下")));
    await until(() => p.toasts.length, "下载好了", 8000);
    await until(() => p.button("下载…"), "框");
    assert.equal(p.all(".page > section")[0].childNodes.length, 0);
    assert.equal(p.all("input[placeholder='qwen3:8b']").length, 1);
  },
  async "关在程序还在问、或者正在放的时候：重新打开，看一眼删除篮再说放没放"() {
    const card = (id) => [
      { id: `a${id}`, role: "assistant", at: 2, by: { service: "openai", model: "fake:tools" }, parts: [{ type: "call", id, name: "stage_for_deletion", args: { scan_id: "s1", paths: [`C:\\data\\${id}`] } }], stop: "tools" },
      { id: `t${id}`, role: "tool", at: 3, call: id, name: "stage_for_deletion", ok: false, text: "", state: "running" },
    ];
    const messages = [{ id: "q", role: "user", at: 1, text: "放" }, ...card("a"), ...card("b")];
    const store = { settings: settings("openai"), open: "c1", chats: [{ id: "c1", title: "放", named: false, created: 1, updated: 2, pieces: 1, bytes: 100 }], "chat/c1/0": { summary: null, messages } };
    const basket = (items) => ({ ...tools(), deletion_basket: { run: () => ({ items }) } });
    const p = await open("openai", { store, tools: basket([{ path: "C:\\data\\b", mine: true }]) });
    await until(() => /^没有放进删除篮$/.test(p.all(".card")[0]?.textContent), "一项都不在篮里的");
    assert.match(p.all(".card")[1].textContent, /可能已经放进删除篮/);
    await until(() => JSON.stringify([...p.host.store.values()]).includes("nothing was put into the Delete basket"), "模型也听到没有放");
  },
  async "「不带位置」一直算数：换了文件夹也不会自己带上"() {
    const p = await open("openai", { scan: { ...scan, filter: "*.iso" } });
    assert.match(p.text(".place-row"), /C:\\data.*过滤：\*\.iso/);
    p.click("提问时不带位置");
    p.emit("context", { language: "zh-CN", theme: "light", scan: { ...scan, folder: "D:\\private" } });
    p.ask("在吗");
    await p.idle();
    assert.doesNotMatch(words(fake.chats()[0]), /private|<view/);
    p.click("提问时带上位置");
    p.ask("再问");
    await p.idle();
    assert.match(words(fake.chats()[1]), /private/);
  },
  async "程序在问的时候：写着在等你决定，换到别的对话也接着；点停下就没有放"() {
    fake.answer = ({ turn }) => (turn ? { text: "好" } : { calls: [{ name: "stage_for_deletion", args: { scan_id: "s1", paths: ["C:\\data\\a"] } }] });
    let answer;
    const asking = { run: (_, signal) => new Promise((ok, no) => ((answer = ok), signal?.addEventListener("abort", () => no(signal.reason)))) };
    const p = await open("openai", { store: { settings: { service: "openai", models: { openai: "fake:tools" } } }, tools: { ...tools(), stage_for_deletion: asking, deletion_basket: { run: () => ({ items: [] }) } } });
    p.ask("放进去");
    await until(() => /在等你决定/.test(p.text(".call")), "写明在等");
    p.click("新对话");
    assert.match(p.text(".notices"), /另一个对话「放进去」还在问模型/);
    p.click("去看");
    await until(() => /在等你决定/.test(p.text(".call")), "回到那个对话");
    answer({ added: 1, refused: [] });
    await until(() => /放进删除篮 1 项/.test(p.text(".card")), "放进去了");
    await p.idle();
    answer = null;
    p.ask("再放一项");
    await until(() => answer, "又在问");
    p.click("停下");
    await p.idle();
    await until(() => /^没有放进删除篮$/.test(p.all(".card").at(-1).textContent), "停下就没有放");
  },
  async "路径里改方向的字：卡片上写出来"() {
    fake.answer = ({ turn }) => (turn ? { text: "好" } : { calls: [{ name: "stage_for_deletion", args: { scan_id: "s1", paths: ["C:\\data\\cod\u202egpj.exe"] } }] });
    const p = await open("openai");
    p.ask("放进去");
    await p.idle();
    assert.match(p.text(".card"), /cod\\u\{202e\}gpj\.exe/);
  },
  async "测试连接停得下"() {
    fake.answer = () => ({ text: "O", endless: true });
    const p = await open("openai");
    p.click("设置");
    await until(() => p.button("测试连接"), "按钮");
    p.click("测试连接");
    await until(() => fake.chats().length, "在试");
    p.click("停下");
    await until(() => fake.dropped === 1, "断开");
    await until(() => p.button("测试连接"), "按钮变回来");
    assert.match(p.text(".checks"), /停下了/);
  },
};

const only = process.env.SK_PAGE_CASE;
if (only) {
  fake = await startFake(() => ({ text: "好" }));
  const here = `http://127.0.0.1:${fake.port}`;
  at = { ollama: `${here}/`, claude: `${here}/`, gemini: `${here}/v1beta/openai/`, openai: `${here}/v1/`, "ollama-library": `${here}/` };
  try {
    await CASES[only]();
    process.exit(0);
  } catch (e) {
    console.error(e instanceof assert.AssertionError ? e.message : e.stack);
    console.error(scene(fake));
    process.exit(1);
  }
}
describe("页面", { concurrency: 8 }, () => {
  for (const name of Object.keys(CASES)) {
    test(name, async () => {
      const { NODE_TEST_CONTEXT, ...env } = process.env;
      const said = await new Promise((done) => execFile(process.execPath, [import.meta.filename], { env: { ...env, SK_PAGE_CASE: name }, timeout: 30_000 * PATIENCE }, (e, _out, err) => done(e ? err.trim() || String(e) : null)));
      assert.equal(said, null, said ?? "");
    });
  }
});
