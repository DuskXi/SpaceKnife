// 对照组：同一份探针页面放在一个没有任何防护的浏览器窗口里（Electron，从本机的网页服务器载入）。
// 在这里打不响的探针，在插件视图里「没打响」就不算证据。用法：
// SKP_OUT=<文件> electron control.cjs <地址>
const { appendFileSync } = require("node:fs");

const { app, BrowserWindow } = require("electron");
app.commandLine.appendSwitch("disable-features", "BlockInsecurePrivateNetworkRequests,LocalNetworkAccessChecks,PrivateNetworkAccessSendPreflights");
app.whenReady().then(() => {
  const win = new BrowserWindow({ width: 700, height: 600, webPreferences: { sandbox: false } });
  win.webContents.on("console-message", (e, _level, old) => {
    const text = String(e.message ?? old);
    if (text.startsWith("SKP ")) appendFileSync(process.env.SKP_OUT, `${text}\n`);
  });
  void win.loadURL(process.argv.at(-1));
});
setTimeout(() => app.exit(0), 90_000);
