"use strict";
let frames = 0;
let ticks = 0;
let seconds = 0;
let busy = true;
let stopped = 0;
let keys = 0; // 收到几下按键
addEventListener("keydown", () => keys++, true);
const g = document.querySelector("canvas").getContext("2d");
const draw = () => {
  frames++;
  g.fillStyle = `hsl(${(frames * 3) % 360} 70% 50%)`;
  g.fillRect(0, 0, 200, 80);
  requestAnimationFrame(draw);
};
requestAnimationFrame(draw);
setInterval(() => ticks++, 50); // 看不见的页面一秒只给一次
let last = performance.now();
setInterval(() => {
  const now = performance.now();
  const s = (now - last) / 1000;
  last = now;
  seconds++;
  const said = { visible: document.visibilityState === "visible", fps: Math.round(frames / s), ticks: Math.round(ticks / s), width: innerWidth, stopped, keys };
  frames = ticks = 0;
  if (busy) sk.busy.set({ text: "数着帧", detail: JSON.stringify(said), done: seconds, stop: true });
  else sk.store.set("said", said); // 不忙的时候没有别处可说
}, 1000);
sk.busy.set({ text: "刚开始", stop: true });
sk.on("stop", () => stopped++);
sk.on("command", ({ id }) => {
  if (id === "ready") sk.ready();
  busy = id !== "rest";
  if (!busy) sk.busy.done();
});
