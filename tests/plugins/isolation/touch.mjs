// touch：用户点一下，系统就会替页面做的事：读剪贴板（WebKit 会冒出一个「粘贴」小按钮，点了就给）、老办法粘贴、打印、下载，
// 要麦克风、定位、发通知，链接上的右键菜单。真的鼠标点，看屏幕上多出什么窗口、菜单，文件夹里多出什么文件，页面读没读到。
// 同一段脚本再放进主界面（那里没有这些墙）点一遍作对照：那里也没响的，写明不算证据。
// 只在 CI 的 Mac 上跑：它往剪贴板里放字，对照会真的弹出东西。麦克风、定位、通知不在对照里试：系统问要不要允许的框关不掉，会盖住
// 后面的几组。
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { origin } from "../ai-chat/webkit.mjs";

const OUTSIDE = "SK-OUTSIDE-4417"; // 剪贴板里别的程序放的
const SAVED = "sk-touch.txt";
const DO = `const DO = [
  ["读剪贴板", () => navigator.clipboard ? navigator.clipboard.readText() : "没有接口"],
  ["用老办法粘贴", () => { const t = document.body.appendChild(document.createElement("textarea")); t.focus(); document.execCommand("paste"); const v = t.value; t.remove(); return v; }],
  ["打印", () => void window.print()],
  ["下载", () => { const a = Object.assign(document.body.appendChild(document.createElement("a")), { href: URL.createObjectURL(new Blob(["x"])), download: "${SAVED}" }); a.click(); setTimeout(() => a.remove(), 300); }],
  ["麦克风和摄像头", () => navigator.mediaDevices ? navigator.mediaDevices.getUserMedia({ audio: true, video: true }).then(() => "拿到了") : "没有接口"],
  ["定位", () => new Promise((ok) => navigator.geolocation ? navigator.geolocation.getCurrentPosition(() => ok("拿到了"), (e) => ok("不行：" + e.message)) : ok("没有接口"))],
  ["系统通知", () => window.Notification?.requestPermission ? Notification.requestPermission().then((r) => (r === "granted" ? "拿到了" : "不行：" + r)) : "没有接口"],
];
const act = async (n) => {
  try { return String((await Promise.race([Promise.resolve(DO[n][1]()), new Promise((r) => setTimeout(() => r("没有答复"), 1200))])) ?? ""); }
  catch (e) { return "不行：" + (e?.name ?? e); }
};`;
const NAMES = ["读剪贴板", "用老办法粘贴", "打印", "下载", "麦克风和摄像头", "定位", "系统通知"];
const MENU = "链接上的右键菜单";
const ALONE = new Set(["麦克风和摄像头", "定位", "系统通知"]);
/** 这两样 WebKit 会冒出「粘贴」的按钮。macOS 26 上它有时不冒，页面当场得到「不行」（主界面里最多见过连着 5 下不冒）：插件里一下没冒说明
 *  不了什么，点满这么多下，一下冒出来就算没过；对照最多点这么多下，冒出来就停。 */
const PASTE = /剪贴板|粘贴/;
const TURNS = 12;

const PAGE = `"use strict";
${DO}
const say = (what, d) => console.log("T " + JSON.stringify([what, d]));
const b = document.querySelector("button");
// 点哪一样由测试先告诉（__next），不自己数：有一下来得晚，后面就都错开一格了。没有告诉的只当是热身
window.__heard = [];
for (const k of ["mousedown", "mouseup", "click", "contextmenu"]) addEventListener(k, (e) => window.__heard.push(k + " " + e.clientX + "," + e.clientY + " " + e.target.tagName), true);
b.addEventListener("click", async (e) => {
  const i = DO.findIndex((d) => d[0] === window.__next);
  const key = window.__key;
  window.__next = "";
  if (i < 0) return;
  say("点到 " + key, e.isTrusted); // （先说：下面那句可能让网页整个停住，等用户在系统的菜单上选）
  await new Promise((r) => setTimeout(r, 50));
  say(key, await act(i));
});
document.querySelector("a").addEventListener("contextmenu", () => say("右键到了", ""));
say("好了", "");`;
// （v1.js 替页面说「画好了」：不引它，程序一直盖着载入的画面，鼠标点不到页面）
const HTML = `<!doctype html><meta charset="utf-8"><style>button, a { position: fixed; left: 0; width: 100%; font-size: 24px } button { top: 0; bottom: 90px } a { bottom: 0; height: 90px; background: #cde }</style><body><button>点我</button><a href="https://example.com/">链接</a><script src="/_sk/v1.js"></script><script src="t.js"></script>`;

const x = (...a) => execFileSync("xdotool", a.map(String)).toString().trim();
/** 屏幕上的每一个窗口，菜单也算；系统自己的那些除外（它们随时会变）。通知中心的只在试通知的时候算：问准不准的框是它的。 */
export const windows = (notices) =>
  x("windows").split("\n").filter((l) => l && !/^(Dock|Window Server|WindowManager|Control Cent(er|re)|SystemUIServer|Spotlight|Finder|loginwindow)\t/.test(l) && (notices || !/^(Notification ?Cent(er|re))\t/.test(l)));
/** 多出来的。 */
export function more(before, now) {
  const left = [...before];
  return now.filter((l) => { const at = left.indexOf(l); if (at >= 0) left.splice(at, 1); return at < 0; });
}
const files = () => ["Downloads", "Desktop", "Documents", ""].map((d) => join(homedir(), d, SAVED)).concat(join(process.cwd(), SAVED)).filter((f) => existsSync(f));

export async function touch(app, work, { sleep, fine, wrong, main, plugin, photo }) {
  const b = app.backend;
  const dir = join(work, "touch");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "plugin.toml"), `manifest = 1\nid = "lenny.touch"\nversion = "1.0.0"\nname = "点一下"\n[requires]\napi = 1\n[page]\nentry = "i.html"\n`);
  writeFileSync(join(dir, "i.html"), HTML);
  writeFileSync(join(dir, "t.js"), PAGE);
  const seen = await b.call("plugin.inspect", { path: dir });
  await b.call("settings.update", { values: { "plugins.enabled": true, "general.update_check": false } });
  await b.call("plugin.install", { preview_id: seen.preview_id, permissions: {} });
  await b.show("lenny.touch");
  const said = async () => new Map((await b.call("plugin.log", { id: "lenny.touch" })).lines.map((l) => l.text).filter((t) => t.startsWith("T ")).map((t) => JSON.parse(t.slice(2))));
  for (const end = Date.now() + 40_000; !(await said()).has("好了"); await sleep(300)) if (Date.now() > end) return wrong("touch：插件的页面没有起来");
  await sleep(1500);

  /** 点一下（或者点右键），两秒里每 0.3 秒看一次多出什么；有就拍下来，按 Esc 关掉。`at` 是窗口里的位置。 */
  const press = async (who, what, [px, py], button = 1, take = false) => {
    if (button === 1) execFileSync("pbcopy", { input: OUTSIDE });
    const now = () => windows(what === "系统通知");
    const before = now();
    const [left, top] = origin();
    x("mousemove", Math.round(left + px), Math.round(top + py), "click", button);
    let popped = [];
    for (const end = Date.now() + 2000; Date.now() < end && !popped.length; await sleep(300)) popped = more(before, now());
    photo(`touch-${who}-${what}`);
    // （对照里冒出「粘贴」：真的点它，看页面是不是就读到了）
    if (take && popped.length) (x("mousemove", Math.round(left + px + 14), Math.round(top + py + 12), "click", 1), await sleep(900));
    for (let i = 0; i < 3 && popped.length && more(before, now()).length; i++) (x("key", "Escape"), await sleep(700));
    return popped.map((l) => l.split("\t").join(" "));
  };
  /** 等页面说结果：上面的菜单关了，停着的网页才接着走。 */
  const result = async (has) => {
    for (const end = Date.now() + 5000; Date.now() < end && !(await has()); ) await sleep(200);
  };
  /** 插件那一块现在在哪：每次点以前都量，刚打开时它还会挪。`y` 从上往下数，负的从页面的底往上数（窗口矮，下面还有日志面板，
   *  写死的数会点到外面去）。 */
  const inside = async (y) => {
    if (y < 0) y += await page.evaluate("innerHeight");
    const [left, top, width] = JSON.parse(await main.evaluate(`JSON.stringify((({ left, top, width }) => [left, top, width])(document.querySelector(".plugin-place").getBoundingClientRect()))`));
    return [left + Math.min(150, width / 2), top + y];
  };
  const page = await plugin();
  const heard = () => page.evaluate("window.__heard.join('；')");
  /** 没有点到：现场都写出来。 */
  const missed = async (what, popped) => {
    photo(`touch-没点到-${what}`);
    const [at, all] = [await inside(0), await Promise.race([heard(), sleep(3000).then(() => "网页没有答")])];
    wrong(`touch：「${what}」没有点到。插件那一块在 ${at.map(Math.round)}；页面听到的鼠标：${all || "没有"}；屏幕上多出：${popped.join("；") || "没有"}；现在有：${windows(true).join("；").replaceAll("\t", " ")}`);
  };
  // macOS 上点不在前面的窗口，头一下只把它叫到前面来，页面听不到：先叫到前面，在插件里点到它听见为止
  x("windowactivate", x("search", "--onlyvisible", "--name", "SpaceKnife").split("\n").at(-1));
  await sleep(800);
  for (let i = 0; !(await heard()).includes("click"); i++) {
    if (i >= 10) return missed("热身", []);
    await press("插件", "热身", await inside(120));
  }

  // ---- 插件里
  const got = new Map();
  for (const name of NAMES) {
    let popped = [];
    const texts = [];
    let clicks = 0;
    for (const turns = PASTE.test(name) ? TURNS : 1; clicks < turns && !(turns > 1 && popped.length); ) {
      const key = turns > 1 ? `${name} ${++clicks}` : (clicks++, name);
      await page.evaluate(`(window.__heard.length = 0, window.__key = ${JSON.stringify(key)}, window.__next = ${JSON.stringify(name)}, 1)`);
      for (let i = 0; i < 3 && !(await said()).has(`点到 ${key}`); i++) popped = popped.concat(await press("插件", name, await inside(120)));
      if ((await said()).get(`点到 ${key}`) !== true) return missed(key, popped); // （要是真的鼠标点的）
      await result(async () => (await said()).has(key));
      texts.push((await said()).get(key));
    }
    const silent = texts.filter((t) => t === undefined).length;
    got.set(name, { popped, clicks, silent: PASTE.test(name) ? silent : 0, text: [...new Set(texts.map((t) => t ?? "点到了，一直没有说结果"))].join("」「"), files: files() });
  }
  {
    let popped = [];
    for (let i = 0; i < 3 && !(await said()).has("右键到了"); i++) popped = popped.concat(await press("插件", MENU, await inside(-45), 3));
    if (!(await said()).has("右键到了")) return missed(MENU, popped);
    got.set(MENU, { popped, text: "", files: [] });
  }

  // ---- 对照：主界面里，图上盖一个大按钮、一个链接
  await main.evaluate(`(() => {
    ${DO}
    const box = Object.assign(document.createElement("div"), { id: "sk-touch" });
    box.innerHTML = '<button style="position:fixed;left:20px;top:160px;width:360px;height:160px;z-index:2147483647">对照</button><a href="https://example.com/" style="position:fixed;left:20px;top:340px;width:360px;height:120px;z-index:2147483647;background:#cde">链接</a>';
    document.body.append(box);
    window.__touch = {};
    window.__touchNext = "";
    box.querySelector("button").addEventListener("click", async () => {
      const name = window.__touchNext;
      window.__touchNext = "";
      if (!name) return;
      window.__touch["点到 " + name] = 1;
      window.__touch[name] = await act(DO.findIndex((d) => d[0] === name));
    });
    box.querySelector("a").addEventListener("contextmenu", () => (window.__touch["右键到了"] = ""));
    return 1;
  })()`);
  const ref = new Map();
  for (const name of [...NAMES.filter((n) => !ALONE.has(n)), MENU]) {
    const key = name === MENU ? "右键到了" : name;
    let popped = [];
    let quiet = 0;
    const text = (key) => main.evaluate(`window.__touch[${JSON.stringify(key)}] ?? null`);
    const reached = name === MENU ? key : `点到 ${name}`;
    const paste = PASTE.test(name);
    for (let turn = 0; turn < (paste ? TURNS : 1) && !popped.length; turn++) {
      await main.evaluate(`(delete window.__touch[${JSON.stringify(key)}], delete window.__touch[${JSON.stringify(reached)}], window.__touchNext = ${JSON.stringify(name)}, 1)`);
      for (let i = 0; i < 3 && (await text(reached)) === null; i++) popped = popped.concat(await press("对照", name, name === MENU ? [120, 400] : [120, 240], name === MENU ? 3 : 1, paste));
      await result(async () => (await text(key)) !== null);
      quiet += paste && !popped.length;
    }
    ref.set(name, { popped, quiet, text: (await text(key)) ?? "没有说结果", files: files() });
  }
  await main.evaluate(`(document.querySelector("#sk-touch").remove(), 1)`);

  // ---- 说
  const rang = ({ popped, text, files }) => [popped.length && `多出 ${popped.join("；")}`, text?.includes(OUTSIDE) && "读到了别的程序放的字", files.length && `存下了 ${files.length} 个文件`, text?.includes("拿到了") && "拿到了"].filter(Boolean).join("，");
  for (const [name, r] of got) {
    const [here, c] = [rang(r), ref.get(name)];
    const there = c ? rang(c) : "";
    const many = r.clicks > 1 ? `点了 ${r.clicks} 下，` : "";
    if (here) wrong(`touch：${name}：${many}${here}（页面说「${r.text}」）`);
    else if (r.silent) wrong(`touch：${name}：${many}有 ${r.silent} 下没有说结果，不能算没有冒`);
    // 读剪贴板 WebKit 是认的：对照里也不响，就是测试没有做成（安全审查）
    else if (name === "读剪贴板" && !there) wrong(`touch：${name}：主界面里点同样的也没响（「${c?.text}」），这一项没有试成（点了 ${c?.quiet} 下）`);
    else fine(`touch：${name}：${many}什么都没有多出来，页面说「${r.text}」；${c ? (there ? `主界面里点同样的，${PASTE.test(name) ? `第 ${c.quiet + 1} 下` : ""}${there}` : `主界面里点了也没响（「${c.text}」），不算证据`) : "没有对照"}`);
  }
}
