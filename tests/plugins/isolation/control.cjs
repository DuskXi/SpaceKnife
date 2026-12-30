// 对照组：同一份探针页面放在一个没有任何防护的浏览器窗口里（Electron，从本机的网页服务器载入）。
// 在这里打不响的探针，在插件视图里「没打响」就不算证据。用法：
// SKP_OUT=<文件> electron control.cjs <地址>
const { appendFileSync } = require("node:fs");

const { app, BrowserWindow, session } = require("electron");
app.commandLine.appendSwitch("disable-features", "BlockInsecurePrivateNetworkRequests,LocalNetworkAccessChecks,PrivateNetworkAccessSendPreflights");
// 权限都给（Electron 默认就是这样），但别动用户的东西：麦克风用假的，不问定位。
// 系统通知不经过窗口，隐藏桌面也挡不住：探针页面自己不发（probe.js 的 perm.notify）
app.commandLine.appendSwitch("use-fake-device-for-media-stream");
app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_wc, permission, done) => done(permission !== "geolocation"));
  const open = (url) => {
    // （页面自己开的窗口不露面：点链接的那一种一下开出十几个，盖住了它，慢的机器上它被放慢，后面的就试不完）
    const win = new BrowserWindow({ width: 700, height: 600, webPreferences: { sandbox: false, backgroundThrottling: false } });
    win.webContents.setWindowOpenHandler(() => ({ action: "allow", overrideBrowserWindowOptions: { show: false } }));
    void win.loadURL(url);
    return win.webContents;
  };
  const page = open(process.argv.at(-1));
  page.on("console-message", (e, _level, old) => {
    const text = String(e.message ?? old);
    if (text.startsWith("SKP ")) appendFileSync(process.env.SKP_OUT, `${text}\n`);
  });
  // 把自己导航走的几种（nav.js）：这里第一种就真的走了，后面的轮不到，所以一种开一个窗口
  page.on("will-navigate", (e) => {
    const to = new URL(e.url);
    const all = to.searchParams.get("x")?.split(",") ?? [];
    if (all.length < 2) return;
    e.preventDefault();
    for (const x of all) (to.searchParams.set("x", x), open(to.href));
  });
});
setTimeout(() => app.exit(0), 270_000); // （run.mjs 等它四分钟）
