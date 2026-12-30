// 把手试的插件拼成一个网页，在 Safari 里开一遍作对照：node tests/plugins/isolation/by-hand/control.mjs <写到哪.html>
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const read = (f) => readFileSync(join(import.meta.dirname, f), "utf8");
writeFileSync(process.argv[2], `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8" /><title>对照（在 Safari 里开）</title><style>${read("style.css")}</style></head>
<body><script>${read("hand.js")}</script></body></html>
`);
