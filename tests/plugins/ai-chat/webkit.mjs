// WebKitGTK 的页面，照 run.mjs 里 Page 用到的那几条命令回答：Linux 上的 Tauri 没有 CDP，有 WebKit 自己的
// 远程检查器（WEBKIT_INSPECTOR_HTTP_SERVER）。插件的视图平时关着它，linux.sh 只在容器里那份源码上打开。
// 鼠标和键盘是 xdotool 发的真的 X11 事件；文字用 execCommand 放进去，因为 xdotool 打不好中文。

import { execFileSync } from "node:child_process";

const x = (...a) => execFileSync("xdotool", a.map(String)).toString().trim();

/** 检查器列出的页面：[{ url, socket }]。 */
export async function targets(port) {
  const html = await (await fetch(`http://127.0.0.1:${port}/`)).text();
  const plain = (t) => t.replaceAll("&amp;", "&").replaceAll("&#x2F;", "/");
  return [...html.matchAll(/class="targeturl">([^<]*)<[\s\S]*?(\/socket\/\d+\/\d+\/\w+)/g)].map((m) => ({ url: plain(m[1]), socket: `ws://127.0.0.1:${port}${m[2]}` }));
}

/** 窗口里网页的左上角在屏幕的哪里。 */
export function origin() {
  // （一边列一边有窗口关掉，xdotool 就报错：再找一次）
  let win;
  for (let i = 0; !win; i++)
    try {
      win = x("search", "--onlyvisible", "--name", "SpaceKnife").split("\n").at(-1);
    } catch (e) {
      if (i > 5) throw e;
    }
  const at = Object.fromEntries(x("getwindowgeometry", "--shell", win).split("\n").map((l) => l.split("=")));
  return [Number(at.X), Number(at.Y)];
}

/** 真的鼠标，点在窗口里的这一处（只在 Linux 上，Electron 也行）。 */
export function mouse(px, py) {
  const [left, top] = origin();
  x("mousemove", Math.round(left + px), Math.round(top + py), "click", 1);
}

export class WebKit {
  n = 0;
  pending = new Map();
  /** `place`：这个页面在窗口里的左上角（插件的视图在面板里）。 */
  constructor(place = async () => [0, 0]) {
    this.place = place;
  }
  async open(url) {
    this.ws = new WebSocket(url);
    const target = new Promise((ok) => {
      this.ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.method === "Target.targetCreated" && m.params.targetInfo.type === "page" && !m.params.targetInfo.isProvisional) ok((this.target = m.params.targetInfo.targetId));
        if (m.method === "Target.didCommitProvisionalTarget") this.target = m.params.newTargetId;
        if (m.method !== "Target.dispatchMessageFromTarget") return;
        const r = JSON.parse(m.params.message);
        this.pending.get(r.id)?.(r);
        this.pending.delete(r.id);
      };
    });
    await new Promise((ok, no) => ((this.ws.onopen = ok), (this.ws.onerror = () => no(new Error("连不上检查器")))));
    await Promise.race([target, new Promise((_, no) => setTimeout(() => no(new Error("检查器没有说是哪个页面")), 5000))]);
    return this;
  }
  send(method, params = {}) {
    return new Promise((ok, no) => {
      const id = ++this.n;
      const late = setTimeout(() => no(new Error(`${method} 10 秒没有答复`)), 10_000);
      this.pending.set(id, (m) => (clearTimeout(late), m.error ? no(new Error(m.error.message)) : ok(m.result)));
      this.ws.send(JSON.stringify({ id: ++this.n, method: "Target.sendMessageToTarget", params: { targetId: this.target, message: JSON.stringify({ id, method, params }) } }));
    });
  }
  async evaluate(expression) {
    let r = await this.send("Runtime.evaluate", { expression });
    if (r.result.className === "Promise" && !r.wasThrown) r = await this.send("Runtime.awaitPromise", { promiseObjectId: r.result.objectId });
    if (r.wasThrown) return { exceptionDetails: { text: r.result.description ?? String(r.result.value) } };
    if (r.result.type !== "object" || r.result.subtype === "null") return { result: { value: r.result.subtype === "null" ? null : r.result.value } };
    const s = await this.send("Runtime.callFunctionOn", { objectId: r.result.objectId, functionDeclaration: "function () { return JSON.stringify(this) }", returnByValue: true });
    return { result: { value: JSON.parse(s.result.value) } };
  }
  /** CDP 的命令，照着做。 */
  async call(method, p = {}) {
    if (method === "Runtime.evaluate") return this.evaluate(p.expression);
    if (method === "Input.dispatchMouseEvent") {
      const [a, b] = [origin(), await this.place()];
      const button = p.button === "right" ? 3 : 1;
      x("mousemove", Math.round(a[0] + b[0] + p.x), Math.round(a[1] + b[1] + p.y), ...({ mousePressed: ["mousedown", button], mouseReleased: ["mouseup", button] }[p.type] ?? []));
      return {};
    }
    if (method === "Input.dispatchKeyEvent") {
      // （按住不放的：框选时的 Ctrl）
      if (p.key === "Control") return x(p.type === "keyUp" ? "keyup" : "keydown", "Control_L"), {};
      if (p.type !== "keyUp") x("key", `${p.modifiers & 2 ? "ctrl+" : ""}${{ Enter: "Return" }[p.key] ?? p.key}`);
      return {};
    }
    if (method === "Input.insertText") return this.evaluate(`document.execCommand("insertText", false, ${JSON.stringify(p.text)})`);
    if (method === "Page.captureScreenshot") {
      const { result } = await this.evaluate("[innerWidth, innerHeight]");
      const { dataURL } = await this.send("Page.snapshotRect", { x: 0, y: 0, width: result.value[0], height: result.value[1], coordinateSystem: "Viewport" });
      return { data: dataURL.split(",")[1] };
    }
    return {};
  }
}
