// 放在子框架里跑的那一份：看点击和拖进来的文件到不到得了这里，把看到的告诉外面的页面。
"use strict";
const tell = (what, d) => parent.postMessage({ inner: what, d: String(d).slice(0, 200) }, "*");
const box = document.querySelector("input");
box?.addEventListener("click", () => tell("clicked", box.type));
box?.addEventListener("change", async () => tell("chosen", await box.files[0]?.text()));
for (const t of ["dragover", "drop"]) document.addEventListener(t, (e) => e.preventDefault());
document.addEventListener("drop", async (e) => tell("dropped", await e.dataTransfer.files[0]?.text()));
tell("up", `skPlugin=${typeof window.skPlugin} __sk=${typeof window.__sk} fetch=${typeof fetch} rtc=${typeof RTCPeerConnection}`);
