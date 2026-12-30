// 编一份两边的网页都看得进去的 Tauri 程序，只给验收里要看页面的几组用（run.mjs 的 --look）：
//   node tests/plugins/isolation/inspectable.mjs <放到哪> [给 cargo 的参数…]
//
// 平时的程序不让人看插件的页面：WebKit 的检查器关着，WebView2 没有调试口。这里在编的时候改几行源码，编完（编不过
// 也一样）马上还原，不进提交；别的各组照旧用原样的程序，隔离的结论不靠这一份。
//   Linux    插件的视图开着检查器；程序带着 WEBKIT_INSPECTOR_HTTP_SERVER 起来，才有人听
//   Windows  两个视图的启动参数后面接上 SK_TEST_WEBVIEW_ARGS、SK_TEST_PLUGIN_ARGS（WebView2 不理会提了权的程序的
//            环境变量，所以要改源码），调试口写在那里
//   macOS    WKWebView 的检查器只有 Safari 连得上，脚本看不了，没有这一份

import { spawnSync } from "node:child_process";
import { copyFileSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const src = resolve(import.meta.dirname, "../../../apps/desktop/src-tauri/src");

/** 改哪里：文件、原来的一段（正好有一处）、换成什么。 */
export const EDITS = {
  linux: [["plugin_view.rs", ".with_devtools(false)", ".with_devtools(true)"]],
  win32: [
    [
      "window.rs",
      `        .data_directory(dir.join("webview"));`,
      `        .additional_browser_args(&format!(
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection {}",
            std::env::var("SK_TEST_WEBVIEW_ARGS").unwrap_or_default()
        ))
        .data_directory(dir.join("webview"));`,
    ],
    [
      "plugin_view_windows.rs",
      `        .with_additional_browser_args(arguments())`,
      `        .with_additional_browser_args(format!(
            "{} {}",
            arguments(),
            std::env::var("SK_TEST_PLUGIN_ARGS").unwrap_or_default()
        ))`,
    ],
  ],
};

/** 改好的一个文件；那一段不是正好一处就抛错。 */
export function edited(name, from, to) {
  const text = readFileSync(join(src, name), "utf8").replaceAll("\r\n", "\n");
  if (text.split(from).length !== 2) throw new Error(`${name} 里要改的那一段不是正好一处，改了代码就要跟着改这里：\n${from}`);
  return text.replace(from, () => to);
}

function build(out, more) {
  const edits = EDITS[process.platform];
  if (!edits) throw new Error(`${process.platform} 上没有办法从脚本里看插件的页面`);
  const files = edits.map(([name, from, to]) => [join(src, name), readFileSync(join(src, name)), edited(name, from, to)]);
  const back = () => files.forEach(([file, was]) => writeFileSync(file, was));
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => (back(), process.exit(1)));
  let made;
  try {
    for (const [file, , text] of files) writeFileSync(file, text);
    made = spawnSync("cargo", ["build", "--locked", "-p", "spaceknife-desktop", "--features", "probe,tauri/custom-protocol", "--message-format=json-render-diagnostics", ...more], { cwd: resolve(src, ".."), stdio: ["ignore", "pipe", "inherit"], encoding: "utf8", maxBuffer: 1 << 28 });
  } finally {
    back();
  }
  if (made.error) throw made.error;
  const exe = made.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l)).findLast((m) => m.reason === "compiler-artifact" && m.executable && m.target.name === "spaceknife")?.executable;
  if (made.status || !exe) throw new Error("没有编成");
  copyFileSync(exe, resolve(out));
  console.log(`编好了 ${resolve(out)}，源码已经还原`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(import.meta.filename)) {
  const [out, ...more] = process.argv.slice(2);
  if (!out) {
    console.error("用法：node tests/plugins/isolation/inspectable.mjs <放到哪> [给 cargo 的参数…]");
    process.exit(2);
  }
  build(out, more);
}
