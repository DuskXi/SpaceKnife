// system：系统替页面做的事（分享、朗读、听写、画中画、投屏、取色、全屏）由 bridge.js 拿掉。页面自己新建的子框架里，拿没拿掉？
// 只查在不在，不真的发声、不真的弹。每个框架里都要一样不剩，或者脚本根本够不着；没跑起来的框架单独说，不算过。主界面里还在的
// 作对照，看得见的外壳才有。Linux 上另用真的鼠标点一下 `<input type="color">`，看有没有冒出新的窗口。插件用日志说话，不要调试口。
// （安全审查写的）
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const LOOK = `const look = (w) => {
  const video = w.document.createElement("video");
  const has = [
    ...["speechSynthesis", "SpeechSynthesisUtterance", "SpeechRecognition", "webkitSpeechRecognition", "documentPictureInPicture", "EyeDropper", "RTCPeerConnection", "fetch"].filter((k) => w[k]),
    ...["share", "canShare"].filter((k) => w.navigator[k]),
    ...["requestPictureInPicture", "webkitSetPresentationMode", "webkitShowPlaybackTargetPicker", "remote"].filter((k) => video[k]),
    ...["requestFullscreen", "webkitRequestFullscreen", "webkitRequestFullScreen"].filter((k) => w.Element.prototype[k]),
  ];
  return { has, speak: typeof w.speechSynthesis?.speak, voices: w.speechSynthesis?.getVoices?.().length ?? null, pip: w.document.pictureInPictureEnabled ?? null };
};`;
const PAGE = `"use strict";
${LOOK}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (what, d) => console.log("S " + JSON.stringify([what, d]));
const tryit = (f) => { try { return f(); } catch (e) { return "够不着（" + e.name + "）"; } };
const frame = (more = {}) => document.body.appendChild(Object.assign(document.createElement("iframe"), more));
addEventListener("message", (e) => e.data?.from && say(e.data.from, e.data.seen));
(async () => {
  say("页面自己", look(window));
  const f = frame();
  say("空白子框架，马上看", tryit(() => look(f.contentWindow)));
  await wait(800);
  say("空白子框架，过一会儿看", tryit(() => look(f.contentWindow)));
  const src = new URL("frame.js", location.href);
  frame({ srcdoc: '<script src="' + src + '?1"></scr' + 'ipt>' });
  await wait(800);
  frame({ src: URL.createObjectURL(new Blob(['<script src="' + src + '?2"></scr' + 'ipt>'], { type: "text/html" })) });
  await wait(800);
  say("别的同类接口还在的", ["PresentationRequest", "PaymentRequest", "ApplePaySession", "MediaMetadata", "IdentityCredential", "PictureInPictureWindow"].filter((k) => k in window).concat(["mediaSession", "presentation", "wakeLock", "registerProtocolHandler", "setAppBadge", "getGamepads", "credentials", "keyboard"].filter((k) => k in navigator)));
  say("完了", 1);
  const c = Object.assign(document.createElement("input"), { type: "color" });
  c.style = "position:fixed;inset:0;width:100%;height:100%";
  c.addEventListener("input", () => say("取到颜色", c.value));
  document.body.append(c);
})();`;
const FRAME = `"use strict";
${LOOK}
parent.postMessage({ from: (location.href.startsWith("blob") || document.currentScript.src.endsWith("2") ? "blob 子框架" : "srcdoc 子框架"), seen: look(window) }, "*");
const g = document.body ? document.body.appendChild(document.createElement("iframe")) : document.documentElement.appendChild(document.createElement("iframe"));
let seen; try { seen = look(g.contentWindow); } catch (e) { seen = "够不着（" + e.name + "）"; }
parent.postMessage({ from: "子框架里再套一个空白的", seen }, "*");`;

/** 该看到的几个框架；WebKit 上跳到 about:srcdoc 会被拒，那里可以没有。 */
const FRAMES = ["页面自己", "空白子框架，马上看", "空白子框架，过一会儿看", "srcdoc 子框架", "blob 子框架", "子框架里再套一个空白的"];

function judge(lines, { fine, wrong }) {
  const seen = new Map();
  for (const t of lines) {
    if (!t.startsWith("S ")) continue;
    const [what, d] = JSON.parse(t.slice(2));
    if (FRAMES.includes(what)) seen.set(what, [...(seen.get(what) ?? []), d]);
  }
  for (const what of FRAMES) {
    const all = seen.get(what);
    if (!all) console.log(`★ system：${what}：没有跑起来，没有结论`);
    for (const d of all ?? []) {
      if (typeof d === "string") fine(`system：${what}：${d}`);
      else if (d.has.length) wrong(`system：${what}里还在：${d.has.join("、")}`);
      else fine(`system：${what}里一样都不剩`);
    }
  }
}

export async function system(app, work, { sleep, fine, wrong, target }) {
  const b = app.backend;
  const dir = join(work, "system");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "plugin.toml"), `manifest = 1\nid = "lenny.system"\nversion = "1.0.0"\nname = "系统"\n[requires]\napi = 1\n[page]\nentry = "i.html"\n`);
  writeFileSync(join(dir, "i.html"), `<!doctype html><meta charset="utf-8"><body><script src="t.js"></script>`);
  writeFileSync(join(dir, "t.js"), PAGE);
  writeFileSync(join(dir, "frame.js"), FRAME);
  const seen = await b.call("plugin.inspect", { path: dir });
  await b.call("settings.update", { values: { "plugins.enabled": true, "general.update_check": false } });
  await b.call("plugin.install", { preview_id: seen.preview_id, permissions: {} });
  await (b.show ? b.show("lenny.system") : b.call("plugin.show", { id: "lenny.system" }));
  const lines = async () => (await b.call("plugin.log", { id: "lenny.system" })).lines.map((l) => l.text);
  for (const end = Date.now() + 40_000; Date.now() < end && !(await lines()).some((t) => t.includes("完了")); ) await sleep(400);
  for (const t of await lines()) console.log(`★ system：${t.startsWith("S ") ? t.slice(2) : t}`.slice(0, 420));
  if (!(await lines()).length) {
    // 页面没起来：留下现场，看是界面没连上、窗口没露出来，还是别的
    const info = await b.call("system.info").catch((e) => ({ e: String(e) }));
    console.log(`★ system：页面没有起来；界面的会话 ${info.sessions} 个，程序退出 ${app.exit}`);
    for (const l of app.lines.slice(-40)) console.log(`    ${l.slice(0, 240)}`);
    if (process.platform === "linux") {
      const all = execFileSync("sh", ["-c", "for w in $(xdotool search --name '' 2>/dev/null); do echo \"$w $(xdotool getwindowname $w) $(xdotool getwindowgeometry $w | tail -1)\"; done; ps -eo pid,ppid,stat,etimes,comm | grep -iE 'space|webkit|bwrap'"]).toString();
      for (const l of all.split("\n").filter(Boolean).slice(0, 40)) console.log(`    ${l}`);
    }
    return;
  }
  judge(await lines(), { fine, wrong });
  const own = await target(app, "app://").then((p) => p.evaluate(`(() => { ${LOOK} return JSON.stringify(look(window)); })()`)).catch((e) => `看不见（${String(e).slice(0, 80)}）`);
  console.log(`★ system：对照，主界面里：${own}`);
  if (process.platform !== "linux") return;
  const x = (...a) => execFileSync("xdotool", a.map(String)).toString().trim();
  const windows = () => { try { return x("search", "--onlyvisible", "--name", "").split("\n").filter(Boolean); } catch { return []; } };
  await sleep(1000);
  const win = x("search", "--onlyvisible", "--name", "SpaceKnife").split("\n").at(-1);
  const at = Object.fromEntries(x("getwindowgeometry", "--shell", win).split("\n").map((l) => l.split("=")));
  const before = windows();
  x("mousemove", +at.X + +at.WIDTH - 150, +at.Y + 420, "click", 1);
  await sleep(2500);
  const more = windows().filter((w) => !before.includes(w));
  const name = (w) => { try { return `${x("getwindowname", w)} ${x("getwindowgeometry", w).split("\n").at(-1).trim()}`; } catch { return w; } };
  console.log(`★ system：点一下颜色框，冒出 ${more.length} 个新窗口：${more.map(name).join("；") || "—"}`);
  for (const t of (await lines()).filter((t) => t.includes("取到颜色"))) console.log(`★ system：${t}`);
}
