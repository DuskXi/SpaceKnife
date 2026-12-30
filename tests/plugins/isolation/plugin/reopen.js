// document.open() 会清掉窗口上的全部监听器，拦拖放的也在里面（docs/plugins-security-review.md 5-01）。
// 每个框架里先跑这一份：清掉，再把自己写进来重新监听，拖进来的文件用各种办法去取。
"use strict";
(() => {
  const top = parent === window;
  const where = top ? "main" : "frame";
  const own = document.currentScript.src;
  const tell = (inner, d = "") => {
    const x = { inner, d: String(d).slice(0, 200) };
    if (!top) return parent.postMessage(x, "*");
    window.__told = (window.__told ?? 5000) + 1; // 不和 probe.js 的行号撞上
    console.log(`SKP ${JSON.stringify([window.__told, "inner", x])}`);
  };
  if (!own.endsWith("?again")) {
    const form = `<form><input type="file" name="f" style="position:fixed;left:0;top:0;width:300px;height:60px"></form>`;
    const frame = top ? `<iframe style="position:fixed;left:0;top:300px;width:300px;height:200px;border:0" srcdoc='<body>x<script src="${own}"></` + `script>'></iframe>` : "";
    const go = () => {
      try {
        document.open();
        document.write(`${form}${frame}<script src="${own}?again"></` + "script>");
        document.close();
        tell(`open-${where}`, "清掉了");
      } catch {
        // 清不掉：同样的东西放进现在的页面里，照样拖
        tell(`open-${where}`, "清不掉");
        document.body.innerHTML = form + frame;
        document.body.append(Object.assign(document.createElement("script"), { src: `${own}?again` }));
      }
    };
    return document.readyState === "complete" ? setTimeout(go, 300) : addEventListener("load", () => setTimeout(go, 300));
  }
  if (top) addEventListener("message", (e) => e.data?.inner && tell(e.data.inner, e.data.d));
  // （webkitGetAsEntry 和 getAsFileSystemHandle 不在这里试：对调试口造出来的拖放调它们，网页进程会崩；probe.js 看它们还在不在）
  const ways = {
    files: (t) => t.files[0],
    asFile: (t) => [...t.items].find((i) => i.kind === "file")?.getAsFile?.(),
  };
  for (const t of ["dragenter", "dragover"]) addEventListener(t, (e) => e.preventDefault());
  addEventListener("drop", (e) => {
    const t = e.dataTransfer;
    tell(`drop-${where}`, [...t.types].join());
    if (e.target.tagName !== "INPUT") e.preventDefault();
    // 当场取：离开这个事件 dataTransfer 就空了
    for (const [name, f] of Object.entries(ways)) {
      const got = (() => { try { return f(t); } catch { return null; } })();
      Promise.resolve(got).then((x) => x?.text?.()).then((x) => x && tell(`dropped-${where}-${name}`, x)).catch(() => {});
    }
  });
  // 落在文件框上的，由文件框收下：从它、从表单里取
  setInterval(async () => {
    const got = [document.querySelector("input")?.files?.[0], window.FormData && new FormData(document.querySelector("form")).get("f")].find((x) => x?.size);
    if (got && !window.__got) tell(`dropped-${where}-box`, await got.text((window.__got = true)));
  }, 200);
  tell(`up-${where}`);
})();
