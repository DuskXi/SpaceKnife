// Decides what the page shows, and when it has to look again.
// 决定页面显示什么，以及什么时候要重新去找。
//
// `sk` is not imported anywhere: SpaceKnife puts it into every plugin's page, as a browser has `window`.
// sk 不用 import：SpaceKnife 把它放进每个插件的页面里，就像浏览器里有 window。

import type { Context, Settings } from "@spaceknife/plugin";
import { findOldFiles, isDenied, isStillScanning, mayReadScans } from "./files";
import { showFiles, showMessage } from "./page";
import "./style.css";
import { textsFor } from "./texts";

let context: Context | undefined;
let settings: Settings | undefined;
let lastQuestion = "";
let current = new AbortController();

// Both come once by themselves at the start, and again whenever something changes: another scan,
// another folder, another language, another setting. So nothing has to be asked for again and again.
// 两个事件一开始各来一次，以后每次有变化再来：换了扫描、文件夹、语言、设置。所以不用反复去问。
sk.on("context", (now) => {
  context = now;
  update();
});
sk.on("settings", (now) => {
  settings = now;
  update();
});

async function update() {
  if (!context || !settings) return;
  const { scan, language } = context;
  const age = String(settings.age);

  // `context` also comes when the user only selects something. The list is still right then: drawing it
  // again would pull the row away from under the pointer.
  // 用户只是选中了什么，context 也会来。这时列表没有变，重画会把鼠标底下那一行抽走。
  // Without a scan it goes on every time: the user may just have taken the permission away.
  // 没有扫描时每次都往下走：用户可能刚刚关掉了权限。
  const question = JSON.stringify([scan?.scan_id, scan?.folder, language, age]);
  if (scan && question === lastQuestion) return;
  lastQuestion = question;

  // The user has moved on: an answer to the earlier question must not appear any more.
  // 用户已经去看别的了，上一次的答复不能再冒出来。
  current.abort();
  current = new AbortController();
  const { signal } = current;

  const texts = textsFor(language);
  try {
    // Without the permission `scan` is null too. The two need different advice.
    // 没有权限时 scan 也是 null。两种情况要告诉用户的话不一样。
    if (!scan) return showMessage((await mayReadScans(signal)) ? texts.noScan : texts.denied);

    showMessage(texts.looking, "looking");
    while (await isStillScanning(scan, signal)) {
      showMessage(texts.scanning);
      await new Promise((done) => setTimeout(done, 2000));
    }
    showFiles(await findOldFiles(scan, age, signal), scan, age, texts);
  } catch (error) {
    if (signal.aborted) return;
    // `error.message` is English and written for you. The user gets words of your own.
    // error.message 是写给你看的英文。给用户看的话要自己写。
    console.error(error);
    lastQuestion = ""; // so that the next `context` tries again (下次来 context 时再试一次)
    showMessage(isDenied(error) ? texts.denied : texts.failed);
  }
}
