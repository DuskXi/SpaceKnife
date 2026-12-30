// macOS：没有脚本连得上的检查器，也没有 xdotool。测试用的程序（probe 特性）开一个套接字，让这里在两边的页面里求值
// （src/probe.rs 的 pages）；真的鼠标和键盘由 mac/xdotool.swift 顶替，命令一样；屏幕用系统的 screencapture 截。
// 系统要准：CI 的 Mac 给了终端这几样权限。没有的话 `ready()` 答 false，要它们的几项照名单跳过。

import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { WebKit } from "../ai-chat/webkit.mjs";
import { fromPng, Picture } from "./image.mjs";

const dir = join(tmpdir(), "sk-mac-tools");
const run = (file, ...args) => execFileSync(file, args.map(String), { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
let made = null;

/** 编好替身，放进 PATH；系统准不准动鼠标键盘和截屏。 */
export function ready() {
  if (process.platform !== "darwin") return false;
  if (made !== null) return made;
  try {
    mkdirSync(dir, { recursive: true });
    if (!existsSync(join(dir, "xdotool"))) run("swiftc", "-O", join(import.meta.dirname, "mac", "xdotool.swift"), "-o", join(dir, "xdotool"));
    process.env.PATH = `${dir}:${process.env.PATH}`;
    const says = run("xdotool", "allowed");
    console.log(`· Mac 上的鼠标、键盘和屏幕：${says}`);
    made = !says.includes("false");
  } catch (e) {
    console.log(`· Mac 上动不了鼠标和键盘：${String(e.stderr || e.message).slice(0, 600)}`);
    made = false;
  }
  return made;
}

/** 主界面记在 localStorage 里的（插件上次放在哪）不跟着数据文件夹走，会带到下一组：清掉。只在 CI 上：在谁的 Mac 上跑，清掉的
 *  可能就是他平时用的。 */
export async function forget(evaluate) {
  if (process.env.CI) await evaluate("(localStorage.clear(), 1)");
  else if (!forget.said) console.log("  （不在 CI 上：主界面以前记着的没有清，结果可能受它影响）"), (forget.said = true);
}

/** 别的程序的一个小窗口，顶替 xev。 */
export const other = () => spawn("xdotool", ["other", "other"], { stdio: "ignore" });

/** 屏幕上系统弹出来的框（要不要允许什么的），是谁的、多大。 */
export function boxes() {
  if (!ready()) return [];
  const all = run("xdotool", "windows").split("\n").map((l) => l.split("\t"));
  return all.filter(([owner, , size]) => {
    const [w, h] = size.split("×").map(Number);
    return /UserNotificationCenter|SecurityAgent|CoreServicesUIAgent|universalAccessAuthWarn|tccd/i.test(owner) && w > 150 && h > 80;
  }).map(([owner, layer, size]) => `${owner}（第 ${layer} 层，${size}）`);
}

/** 屏幕上现在的样子，一个点一个像素（高分屏缩回来）。 */
export function screen() {
  if (!ready()) return null;
  const file = join(dir, `screen-${process.pid}.png`);
  run("screencapture", "-x", "-m", "-t", "png", file);
  const all = fromPng(readFileSync(file));
  rmSync(file, { force: true });
  wide ??= Number(run("osascript", "-l", "JavaScript", "-e", 'ObjC.import("AppKit"); $.NSScreen.mainScreen.frame.size.width')) || all.width;
  return shrink(all, all.width / wide);
}
/** 屏幕有多宽，按点算。 */
let wide = null;
function shrink(p, by) {
  if (by <= 1) return p;
  const [width, height] = [Math.floor(p.width / by), Math.floor(p.height / by)];
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) p.data.copy(data, (y * width + x) * 4, (Math.floor(y * by) * p.width + Math.floor(x * by)) * 4, (Math.floor(y * by) * p.width + Math.floor(x * by)) * 4 + 4);
  return new Picture(width, height, data);
}

/** 一个页面（"main" 或 "plugin"），用起来和 WebKit 的检查器一样。 */
export class MacPage extends WebKit {
  constructor(which, place) {
    super(place);
    this.which = which;
    this.waits = [];
  }
  async open(path) {
    this.socket = net.connect(path);
    await new Promise((ok, no) => this.socket.once("connect", ok).once("error", no));
    let rest = "";
    this.socket.on("data", (d) => {
      const lines = (rest + d).split("\n");
      rest = lines.pop();
      for (const l of lines) this.waits.shift()?.(l);
    });
    this.socket.on("error", () => undefined);
    this.socket.unref();
    return this;
  }
  /** 一行问，一行答，按次序。 */
  tell(more) {
    return new Promise((ok, no) => {
      const late = setTimeout(() => no(new Error("Mac 的页面 12 秒没有答复")), 12_000);
      this.waits.push((l) => (clearTimeout(late), ok(l)));
      this.socket.write(`${JSON.stringify({ page: this.which, ...more })}\n`);
    });
  }
  /** 系统只给当场算得出来的值，等着的要自己存下来再问。 */
  async evaluate(expression) {
    const n = ++this.n;
    const begun = await this.tell({ js: `((window.__skAsk ??= {}), Promise.resolve().then(async () => (${expression}\n)).then((v) => (window.__skAsk[${n}] = { v: v === undefined ? null : v }), (e) => (window.__skAsk[${n}] = { e: String(e?.stack ?? e) })), "ok")` });
    if (begun !== '"ok"') return { exceptionDetails: { text: `没有求值（${begun || "没有答"}）：${expression.slice(0, 200)}` } };
    for (const end = Date.now() + 30_000; Date.now() < end; await new Promise((r) => setTimeout(r, 15))) {
      const said = await this.tell({ js: `(() => { const r = window.__skAsk?.[${n}]; if (r) delete window.__skAsk[${n}]; return JSON.stringify(r ?? null); })()` });
      const r = said ? JSON.parse(JSON.parse(said) ?? "null") : null;
      if (r) return "e" in r ? { exceptionDetails: { text: r.e } } : { result: { value: r.v } };
    }
    return { exceptionDetails: { text: `30 秒没有算完：${expression.slice(0, 200)}` } };
  }
  /** 只有截图用得到：网页自己画的样子。 */
  async send(method) {
    if (method !== "Page.snapshotRect") throw new Error(`Mac 上没有 ${method}`);
    const jpeg = Buffer.from(await this.tell({ shot: true }), "base64");
    if (!jpeg.length) throw new Error("没有截到网页");
    mkdirSync(dir, { recursive: true }); // （不动鼠标的测试没有叫过 ready）
    const [from, to] = ["jpg", "png"].map((e) => join(dir, `page-${process.pid}.${e}`));
    writeFileSync(from, jpeg);
    run("sips", "-s", "format", "png", from, "--out", to);
    const { result } = await this.evaluate("innerWidth");
    const p = fromPng(readFileSync(to));
    for (const f of [from, to]) rmSync(f, { force: true });
    return { dataURL: `data:image/png;base64,${shrink(p, p.width / result.value).png().toString("base64")}` };
  }
}
