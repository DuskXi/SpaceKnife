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
  const win = new BrowserWindow({ width: 700, height: 600, webPreferences: { sandbox: false } });
  win.webContents.on("console-message", (e, _level, old) => {
    const text = String(e.message ?? old);
    if (text.startsWith("SKP ")) appendFileSync(process.env.SKP_OUT, `${text}\n`);
  });
  void win.loadURL(process.argv.at(-1));
});
setTimeout(() => app.exit(0), 90_000);
