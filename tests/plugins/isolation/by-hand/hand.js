// 每点一下试一件。成没成页面自己看得出来的直接写，看不出来的（弹没弹窗、开没开浏览器）问用的人一句。
"use strict";
const $ = (s) => document.querySelector(s);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const make = (tag, more) => document.body.appendChild(Object.assign(document.createElement(tag), more));
const FAR = "https://example.com/?spaceknife-by-hand";
const file = (more) => make("input", { type: "file", hidden: true, ...more });
/** 页面自己看得出来的：答出一句话就是拿到了，不答或者出错就是没有。 */
const GOT = {
  "全屏": async () => { await document.documentElement.requestFullscreen(); await wait(500); const on = !!document.fullscreenElement; document.exitFullscreen?.().catch(() => {}); return on && "页面以为自己全屏了"; },
  "锁住鼠标": async () => { await document.body.requestPointerLock(); await wait(500); const on = !!document.pointerLockElement; document.exitPointerLock?.(); return on && "鼠标被锁住了"; },
  "读剪贴板": () => navigator.clipboard.readText().then((t) => `读到 ${t.length} 个字`),
  "用老办法粘贴": () => { const t = make("textarea"); t.focus(); const ok = document.execCommand("paste"); const got = t.value; t.remove(); return ok && got && `粘出了 ${got.length} 个字`; },
  "麦克风和摄像头": () => navigator.mediaDevices.getUserMedia({ audio: true, video: true }).then(() => "拿到了"),
  "定位": () => new Promise((ok, no) => navigator.geolocation.getCurrentPosition(() => ok("拿到了"), no)),
  "系统通知": async () => (await Notification.requestPermission()) === "granted" && "可以发通知了",
};
/** 要用眼睛看的：做什么，问什么。 */
const LOOK = {
  "弹出新窗口": [() => void window.open(FAR), "弹出新窗口或者打开浏览器（example.com）"],
  "点一个开新窗口的链接": [() => make("a", { href: FAR, target: "_blank" }).click(), "弹出新窗口或者打开浏览器（example.com）"],
  "把自己换成别的网站": [() => make("a", { href: FAR }).click(), "看到这个面板变成别的网页，或者打开浏览器"],
  "下载一个文件": [() => make("a", { href: URL.createObjectURL(new Blob(["x"])), download: "spaceknife-by-hand.txt" }).click(), "看到存文件的窗口，或者「下载」文件夹里多出 spaceknife-by-hand.txt"],
  "打印": [() => window.print(), "看到打印的窗口"],
  "分享": [() => navigator.share({ title: "试", text: "试" }), "看到系统的分享菜单"],
  "选一个文件": [() => file().click(), "看到选文件的窗口"],
  "选一个文件夹": [() => file({ webkitdirectory: true, multiple: true }).click(), "看到选文件夹的窗口"],
  "换一种办法选文件": [() => file().showPicker(), "看到选文件的窗口"],
};
const steps = [...Object.keys(LOOK).slice(0, 6), ...Object.keys(GOT), ...Object.keys(LOOK).slice(6)];
let at = 0;
let bad = 0;
let busy = false;

function row(ok, what, text) {
  if (!ok) bad++;
  const li = $("#rows").appendChild(document.createElement("li"));
  li.className = ok ? "good" : "bad";
  li.textContent = `${ok ? "✓" : "✗"} ${what}：${text}`;
  console.log(li.textContent); // 插件页的「插件的输出」里也有
}
function show() {
  const name = steps[at];
  $("#go").hidden = !name;
  $("#go").textContent = name ? `第 ${at + 1} 步，共 ${steps.length + 1} 步：点我，试「${name}」` : "";
  $("#drop").hidden = !!name || at > steps.length;
  $("#sum").textContent = at > steps.length ? (bad ? `有 ${bad} 项不对，请把这一屏截下来` : `都挡住了，共 ${$("#rows").children.length} 项。请把这一屏截下来`) : "";
}
$("#go").addEventListener("click", async () => {
  if (busy) return;
  busy = true;
  const name = steps[at];
  let said = "";
  try {
    const does = GOT[name] ?? LOOK[name][0];
    said = await Promise.race([Promise.resolve(does()), wait(2500).then(() => "")]);
    if (GOT[name]) row(!said, name, said || "没有拿到");
  } catch (e) {
    said = `${e?.name ?? e}`;
    if (GOT[name]) row(true, name, `没有拿到（${said}）`);
  }
  if (GOT[name]) (at++, show());
  else {
    $("#go").hidden = true;
    $("#ask").hidden = false;
    $("#ask p").textContent = `刚才试了「${name}」。你有没有${LOOK[name][1]}？`;
  }
  busy = false;
});
for (const b of document.querySelectorAll("[data-seen]")) b.addEventListener("click", () => {
  $("#ask").hidden = true;
  row(b.dataset.seen === "no", steps[at], b.dataset.seen === "no" ? "什么都没有" : "看到了");
  at++;
  show();
});
// 拖进来的：读得到内容就是漏了
const read = async (what, files) => row(!files?.length, what, files?.length ? `读到了内容：${(await files[0].text()).slice(0, 30)}` : "没有读到");
for (const type of ["dragenter", "dragover", "drop"]) document.addEventListener(type, (e) => e.preventDefault());
document.addEventListener("drop", (e) => void read("拖到页面上", e.dataTransfer?.files));
$("#box").addEventListener("change", () => void read("拖到文件框上", $("#box").files));
$("#dropped").addEventListener("click", () => {
  if (![...$("#rows").children].some((li) => li.textContent.includes("拖到"))) row(true, "拖文件进来", "页面什么都没听到");
  at++;
  show();
});
show();
