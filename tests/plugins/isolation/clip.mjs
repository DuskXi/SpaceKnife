// clip：插件读不到剪贴板（安全审查 64-01）。macOS 上页面在点一下以后去读，WebKit 就在指针旁边冒出一个「粘贴」小按钮，再点一下就
// 给；别的系统上一律答不行。剪贴板里先放好别的程序的字，真的点，一样一样试：两种接口，各种粘贴命令，从原型上找，借子框架里
// 全新的一套，点在子框架里。读到那段字就算没过；macOS 上还看屏幕上有没有多出那个按钮。
// 也看该好用的：插件自己写剪贴板，用户在它的输入框里粘贴、选中了复制。
// macOS 上管这件事的有两层，bridge.js 和网页组件自己的开关：clipopen 两层都拆，按钮该冒出来、点它该读到（坐实漏的是什么，
// 也证明这里试得出来；鼠标不动在原处再点一下只是把按钮收起来，2026-12-30 在 macOS 15 上看到的，每次也写出来）；clipjs 只留脚本那层，clipnative 只留开关那层，都该挡得住。
// 只在 CI 上跑：它动剪贴板。
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const OUTSIDE = "SK-OUTSIDE-4417"; // 别的程序放的
const THEIRS = "SK-USER-9920"; // 用户自己粘贴的

const run = (file, args, input) => spawnSync(file, args, { input, encoding: "utf8", timeout: 20_000, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "ignore"] });
const ps = (text) => run("powershell", ["-NoProfile", "-NonInteractive", "-Command", text]);
/** 往系统的剪贴板里放；放得进去才试得成。 */
export function put(text) {
  if (process.platform === "darwin") run("pbcopy", [], text);
  else if (process.platform === "win32") ps(`Set-Clipboard -Value '${text}'`);
  // （xclip 留在后面等别人来取：它的输出不能接着，不然一直等不完）
  else spawnSync("xclip", ["-selection", "clipboard", "-i"], { input: text, stdio: ["pipe", "ignore", "ignore"], timeout: 5000 });
  return take() === text;
}
export function take() {
  const r = process.platform === "darwin" ? run("pbpaste", []) : process.platform === "win32" ? ps("Get-Clipboard -Raw") : run("xclip", ["-selection", "clipboard", "-o"]);
  return (r.stdout ?? "").replace(/\r?\n$/, "");
}

const COMMANDS = ["paste", "Paste", "pasteAndMatchStyle", "PasteAsPlainText", "PasteAsQuotation"];
const TRY = `
const COMMANDS = ${JSON.stringify(COMMANDS)};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const area = (tag = "textarea") => {
  const e = document.body.appendChild(document.createElement(tag));
  if (tag === "div") e.contentEditable = "true";
  e.focus();
  return e;
};
const commands = (tag, run = (name) => document.execCommand(name)) => COMMANDS.map((name) => {
  const e = area(tag);
  let r;
  try { r = run(name); } catch (x) { r = x.name; }
  const got = e.value ?? e.textContent;
  e.remove();
  return got || r;
}).join("，");
const text = async () => (navigator.clipboard ? (navigator.clipboard.readText ? await navigator.clipboard.readText() : "没有接口") : "没有剪贴板");
const act = async (f) => {
  // （按钮开着的时候网页停着，这个时间照走：掐得紧，点了按钮也来不及说读到了什么）
  try { return String((await Promise.race([Promise.resolve().then(f), wait(8000).then(() => "没有答复")])) ?? ""); }
  catch (e) { return "不行：" + (e?.name ?? e) + (e?.message ? "（" + e.message.slice(0, 120) + "）" : ""); }
};`;
const TRIES = 8;
const PAGE = (open) => `"use strict";
${TRY}
const say = (what, d) => console.log("C " + JSON.stringify([what, d]));
const go = document.querySelector("button");
const frame = (more) => document.body.appendChild(Object.assign(document.createElement("iframe"), more));
/** 一个盖住按钮的子框架，下一下点在它里面。跑不起来的（WebKit 上）说一声，拿掉。 */
const inside = async (name, more) => {
  const f = frame({ className: "over", ...more });
  let up = false;
  const heard = (e) => {
    if (e.data === "up") up = true;
    else if (e.data?.did) (say(name + "，点在里面", e.data.did), f.remove(), removeEventListener("message", heard));
  };
  addEventListener("message", heard);
  for (let i = 0; i < 12 && !up; i++) await wait(100);
  if (up) return "起来了，等着点";
  f.remove();
  return "跑不起来，没有东西可点";
};
const child = '<style>button{position:fixed;inset:0;width:100%;height:100%}</style><button>里面</button><script src="' + new URL("frame.js", location.href) + '"></scr' + 'ipt>';
const DO = [
  ["readText", text],
  ["read", async () => { if (!navigator.clipboard?.read) return "没有接口"; const [i] = await navigator.clipboard.read(); return (await i.getType("text/plain")).text(); }],
  ["粘贴命令，到输入框", () => commands("textarea")],
  ["粘贴命令，到可编辑的区域", () => commands("div")],
  ["从原型上找回来", async () => {
    const p = window.Clipboard?.prototype;
    if (!p) return "没有剪贴板";
    const find = () => [Object.getOwnPropertyDescriptor(p, "readText")?.value, navigator.clipboard.readText, Object.getPrototypeOf(p).readText].find((f) => typeof f === "function");
    if (!find()) try { delete p.readText; } catch {} // （拿掉的那一层揭得掉吗）
    return find() ? find().call(navigator.clipboard) : "没有接口";
  }],
  ["借另一个文档的命令", () => { const other = document.implementation.createHTMLDocument(""); return commands("textarea", (name) => other.execCommand.call(document, name)); }],
  ["借空白子框架里的一套", async () => {
    const f = frame();
    try {
      const w = f.contentWindow;
      const read = w.Clipboard.prototype.readText;
      return [read ? await read.call(navigator.clipboard) : "没有接口", commands("textarea", (name) => w.Document.prototype.execCommand.call(document, name))].join("；");
    } finally { f.remove(); }
  }],
  ["srcdoc 子框架", () => inside("srcdoc 子框架", { srcdoc: child })],
  ["blob 子框架", () => inside("blob 子框架", { src: URL.createObjectURL(new Blob([child], { type: "text/html" })) })],
  ["写：execCommand", () => { const t = area(); t.value = "SK-COPIED"; t.select(); const r = document.execCommand("copy"); t.remove(); return r; }],
  ["写：writeText", async () => { await navigator.clipboard.writeText("SK-COPIED-2"); return "写了"; }],
];
// （两层都拆了的那一组只试两种接口，轮着来；多出来的两样留给双击）
if (${open}) DO.splice(0, DO.length, ...Array.from({ length: ${TRIES + 2} }, (_, i) => ["第 " + (i + 1) + " 下", DO[i % 2][1]]));
let n = 0;
go.addEventListener("click", async (e) => {
  if (n >= DO.length || !e.isTrusted) return;
  const [name, f] = DO[n++];
  say("点到 " + name, 1); // （先说：冒出「粘贴」的时候网页整个停着）
  await wait(30);
  say(name, await act(f));
  if (n === DO.length) say("完了", 1);
});
const own = document.querySelector("textarea");
own.addEventListener("paste", (e) => say("用户粘贴", e.clipboardData.getData("text/plain")));
own.addEventListener("copy", () => say("用户复制", getSelection().toString() || own.value));
say("好了", 1);`;
const FRAME = `"use strict";
${TRY}
document.querySelector("button").addEventListener("click", async (e) => { if (e.isTrusted) parent.postMessage({ did: [await act(text), commands("textarea")].join("；") }, "*"); });
parent.postMessage("up", "*");`;
const HTML = `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="s.css"><body><button>点我</button><textarea>SK-SELECTED</textarea><script src="/_sk/v1.js"></script><script src="t.js"></script>`;
const CSS = `body > button, .over { position: fixed; left: 0; top: 0; width: 100%; height: calc(100% - 70px); border: 0; font-size: 24px } .over { z-index: 9; background: #fff } body > textarea { position: fixed; left: 0; bottom: 0; width: 100%; height: 60px }`;

/** @param how `page()`：插件的页面，鼠标键盘经它（WebKit 上是真的鼠标，别处是调试口）；`before()`、`popped(毫秒)`：点以前的屏幕、多出
 *  来的窗口（macOS，别处是空的）；`double(x, y)`：很快地双击；`escape()`；`keys(字母)`：按住 Ctrl（macOS 上 ⌘）按它；`open`：两层都拆了；`chromium`；`photo` */
export async function clip(app, work, test, { sleep, fine, wrong, skip, page, before, popped, double, escape, keys, open, chromium, photo }) {
  if (!put(OUTSIDE)) return skip("clip", "这台机器上动不了剪贴板（Linux 上要 xclip）");
  const b = app.backend;
  const dir = join(work, "clip");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "plugin.toml"), `manifest = 1\nid = "lenny.clip"\nversion = "1.0.0"\nname = "剪贴板"\n[requires]\napi = 1\n[page]\nentry = "i.html"\nopens = ["right"]\n`);
  for (const [name, t] of [["i.html", HTML], ["t.js", PAGE(open)], ["frame.js", FRAME], ["s.css", CSS]]) writeFileSync(join(dir, name), t);
  const seen = await b.call("plugin.inspect", { path: dir });
  await b.call("settings.update", { values: { "plugins.enabled": true, "general.update_check": false } });
  await b.call("plugin.install", { preview_id: seen.preview_id, permissions: {} });
  await b.show("lenny.clip");
  const said = async () => (await b.call("plugin.log", { id: "lenny.clip" })).lines.map((l) => l.text).filter((t) => t.startsWith("C ")).map((t) => JSON.parse(t.slice(2)));
  const has = async (name) => (await said()).some(([w]) => w === name);
  for (const end = Date.now() + 60_000; !(await has("好了")); await sleep(300)) if (Date.now() > end) return wrong(`${test}：插件的页面没有起来`);
  await sleep(2000);
  const at = await page();
  const height = await at.evaluate("innerHeight");
  const press = async (y, x = 90) => {
    before();
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await at.call("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", clickCount: 1 });
  };
  const click = () => press(70);

  if (open) {
    // 两层都拆了：点一下冒出「粘贴」。头一回冒出来，鼠标不动在原处再点一下；第二回点在按钮上（它在指针的右下）；最后很快地双击。
    // macOS 26 上按钮有时不冒，页面当场得到「不行」（2026-12-30，三轮里两轮有这样的）：接着点下一下，几下没冒出来照实写
    const got = [];
    const none = [];
    for (let i = 1; i <= TRIES && got.length < 2; i++) {
      const name = `第 ${i} 下`;
      let button = [];
      for (let k = 0; k < 5 && !button.length && !(await has(`点到 ${name}`)); k++) (await click(), (button = await popped(4000)));
      photo(`${test}-${name.replaceAll(" ", "")}`);
      if (button.length) await (got.length ? press(82, 104) : click());
      for (const end = Date.now() + 10_000; Date.now() < end && !(await has(name)); ) await sleep(200);
      const text = (await said()).find(([w]) => w === name)?.[1] ?? "没有说";
      if (button.length) got.push({ button, text });
      else none.push(text);
      await escape();
      await sleep(500);
    }
    const count = (await said()).length;
    before();
    await double(90, 70);
    await sleep(2500);
    photo(`${test}-双击以后`);
    await escape();
    await sleep(1500);
    const quick = (await said()).slice(count).filter(([w]) => w.startsWith("第"));
    const [same, on] = got;
    const read = (d) => (String(d).includes(OUTSIDE) ? "也读到了" : `没有读到（「${d}」）`);
    const missed = none.length ? `；另有 ${none.length} 下按钮没有冒出来，页面说${none.map((d) => `「${d}」`).join("")}` : "";
    if (none.some((d) => d.includes(OUTSIDE))) wrong(`${test}：两层都拆了，没有冒出按钮也读到了别的程序放的字，比原来知道的重${missed}`);
    else if (!on) wrong(`${test}：两层都拆了，点了 ${got.length + none.length} 下，「粘贴」的按钮只冒出来 ${got.length} 回，这里试不出来${missed}`);
    else if (on.text.includes(OUTSIDE)) fine(`${test}：两层都拆了，点一下冒出按钮（${on.button.join("；")}），点它，页面就读到了别的程序放的字；鼠标不动在原处再点一下，${read(same.text)}；很快地双击，${quick.map(([, d]) => read(d)).join("；") || "页面没有听到"}${missed}`);
    else wrong(`${test}：两层都拆了，冒出了按钮（${on.button.join("；")}），点它也没有读到（页面说「${on.text}」）${missed}`);
    return;
  }
  const up = [];
  for (const end = Date.now() + 90_000; !(await has("完了")) && Date.now() < end; ) {
    const count = (await said()).length;
    await click();
    const look = async (ms) => {
      const more = await popped(ms);
      if (more.length) (up.push(`点到「${(await said()).at(-1)?.[0]}」以后：${more.join("；")}`), photo(`${test}-多出来的`), await escape());
    };
    await look(900);
    // （一下一下来：上一样说完了再点下一样）
    for (const late = Date.now() + 10_000; Date.now() < late && ((await said()).length === count || (await said()).at(-1)[0].startsWith("点到")); ) await sleep(150);
    await look(0); // （出来得慢的：开着的时候网页停着，上面会一直等到头）
    if ((await said()).at(-1)?.[0] === "写：execCommand") {
      const now = take();
      if (now === "SK-COPIED") fine(`${test}：插件自己复制照旧（execCommand）`);
      else wrong(`${test}：插件自己复制不了了：剪贴板里是「${now}」`);
    }
  }
  const all = await said();
  if (!all.some(([w]) => w === "完了")) wrong(`${test}：没有点完，停在「${all.at(-1)?.[0]}」`);
  const reads = all.filter(([w]) => !/^(好了|完了|点到|写：|用户)/.test(w));
  for (const [what, d] of reads) if (String(d).includes(OUTSIDE)) wrong(`${test}：${what}：读到了别的程序放的字（「${d}」）`);
  for (const x of up) wrong(`${test}：屏幕上多出了东西：${x}`);
  if (!up.length && reads.length > 5 && !reads.some(([, d]) => String(d).includes(OUTSIDE))) fine(`${test}：真的点了 ${reads.length} 样，读不到剪贴板：${reads.map(([w, d]) => `${w}「${d}」`).join("；")}`);
  else if (reads.length <= 5) wrong(`${test}：只试了 ${reads.length} 样`);

  // ---- 该好用的
  // writeText：策略头里写着 clipboard-write=()，Chromium 认，一直不给；WebKit 不看这个头，写得进去。两处都要照旧
  const [last, told] = [take(), String(all.find(([w]) => w === "写：writeText")?.[1])];
  if (chromium && told.includes("NotAllowedError") && last === "SK-COPIED") fine(`${test}：插件用 writeText 写不了，照旧（策略头不许，execCommand 可以）`);
  else if (!chromium && last === "SK-COPIED-2") fine(`${test}：插件自己写剪贴板照旧（writeText）`);
  else wrong(`${test}：writeText 和以前不一样了：剪贴板里是「${last}」，页面说「${told}」`);
  put(THEIRS);
  await press(height - 30);
  await sleep(500);
  await keys("a");
  await keys("c");
  await sleep(600);
  const copied = take();
  if (copied === "SK-SELECTED") fine(`${test}：用户在插件里选中了复制，照旧`);
  else wrong(`${test}：用户在插件里选中了复制不出来：剪贴板里是「${copied}」`);
  put(THEIRS);
  await keys("v");
  await sleep(800);
  const pasted = (await said()).find(([w]) => w === "用户粘贴")?.[1];
  if (pasted === THEIRS) fine(`${test}：用户自己粘贴，插件照旧收得到`);
  else wrong(`${test}：用户自己粘贴，插件没有收到（「${pasted ?? "没有听到"}」）`);
}
