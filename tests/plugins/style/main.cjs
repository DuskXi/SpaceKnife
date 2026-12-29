// The plugins' style sheet (design/plugin.css) in a real browser: a path that is too long keeps its end,
// and none of its characters changes places. A window that is not shown; by hand, with Electron:
//   node_modules/.bin/electron ../../tests/plugins/style      (in apps/electron-shell)
const { app, BrowserWindow } = require("electron");
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const w = new BrowserWindow({ show: false, width: 900, height: 700, webPreferences: { offscreen: true } });
  await w.loadFile(`${__dirname}/paths.html`);
  const all = await w.webContents.executeJavaScript("measure()");
  for (const [ok, what] of all) console.log(`${ok ? "✓" : "✗"} ${what}`);
  app.exit(all.every(([ok]) => ok) ? 0 : 1);
});
