// 三份混杂的盘（全是造的），像真的在用的电脑：系统、应用、缓存、照片、工程、游戏、备份都有一点，没有哪一样特别突出。
// 各有四周前的一份快照，两份都是逐个文件写出来的，自己前后对得上。给真模型的测试用：real-mixed.mjs。
// 一个文件写成 [路径, 大小, 几天前改过, 类别, 几个文件]，见 disk.mjs。

import { diskOf, NOW } from "./disk.mjs";

const GB = 2 ** 30;
const MB = 2 ** 20;
const wobble = (i) => 0.7 + ((i * 7919) % 61) / 100;
const range = (n, f) => Array.from({ length: n }, (_, i) => f(i));

const U = "C:\\Users\\lenny";
const home = [
  ["C:\\pagefile.sys", 19 * GB, 1, "other", 1],
  ["C:\\hiberfil.sys", 12.6 * GB, 2, "other", 1],
  ["C:\\Windows\\WinSxS\\components.dll", 11.2 * GB, 24, "exec", 92000],
  ["C:\\Windows\\System32\\drivers.sys", 9.8 * GB, 9, "exec", 21000],
  ["C:\\Windows\\SoftwareDistribution\\Download\\update.cab", 6.1 * GB, 12, "archive", 640],
  ["C:\\Windows\\Installer\\setup.msi", 4.4 * GB, 210, "archive", 310],
  ["C:\\Program Files\\Editor Suite\\suite.dll", 7.9 * GB, 95, "exec", 4100],
  ["C:\\Program Files\\Video Studio\\studio.dll", 5.2 * GB, 410, "exec", 2900],
  ["C:\\Program Files\\Office\\office.dll", 4.6 * GB, 40, "exec", 5200],
  ["C:\\Program Files (x86)\\Old Printer\\printer.dll", 1.3 * GB, 1500, "exec", 800],
  ["C:\\ProgramData\\Package Cache\\packages.bin", 5.5 * GB, 330, "archive", 1300],
  ...range(5, (i) => [`${U}\\AppData\\Local\\Browser\\Cache\\f_${i}.bin`, 1.5 * GB * wobble(i), 1 + i, "other", 9000]),
  [`${U}\\AppData\\Local\\Chat\\media\\images.dat`, 14.3 * GB, 3, "image", 61000],
  [`${U}\\AppData\\Local\\Chat\\media\\videos.dat`, 9.7 * GB, 18, "video", 2100],
  [`${U}\\AppData\\Local\\pip\\cache\\wheels.bin`, 4.8 * GB, 66, "archive", 1900],
  [`${U}\\AppData\\Local\\Temp\\unpacked.tmp`, 7.4 * GB, 30, "other", 14000],
  [`${U}\\AppData\\Roaming\\Mail\\store.db`, 6.6 * GB, 1, "data", 40],
  [`${U}\\.cargo\\registry\\src.tar`, 5.1 * GB, 25, "archive", 48000],
  [`${U}\\.gradle\\caches\\jars.jar`, 6.9 * GB, 290, "archive", 21000],
  ...["shop-web", "engine", "old-thesis", "site", "robot"].flatMap((n, i) => [
    [`${U}\\code\\${n}\\src\\main.ts`, 0.12 * GB * wobble(i), [4, 11, 1400, 260, 720][i], "code", 1200],
    [`${U}\\code\\${n}\\${["node_modules", "target", "build", "node_modules", "build"][i]}\\out.bin`, [3.1, 17.8, 0.9, 2.2, 5.6][i] * GB, [4, 11, 1400, 260, 720][i], "code", [52000, 9000, 700, 41000, 3100][i]],
    [`${U}\\code\\${n}\\.git\\objects.pack`, [0.4, 2.1, 0.2, 0.3, 1.4][i] * GB, [4, 11, 1400, 260, 720][i], "data", 300],
  ]),
  ...range(6, (i) => [`${U}\\Pictures\\${2021 + i}\\IMG.jpg`, 4.2 * GB * wobble(i * 3), 2000 - i * 365 + 40, "image", 1400]),
  ...range(9, (i) => [`${U}\\Videos\\screen-${i + 1}.mkv`, 2.6 * GB * wobble(i * 5), 20 + i * 47, "video", 1]),
  ...range(14, (i) => [`${U}\\Downloads\\${["setup", "slides", "backup", "font-pack", "driver"][i % 5]}-${i}.${["exe", "pptx", "zip", "zip", "exe"][i % 5]}`, 0.55 * GB * wobble(i * 7), 15 + i * 58, ["exec", "doc", "archive", "archive", "exec"][i % 5], 1]),
  [`${U}\\Downloads\\linux-image.iso`, 5.8 * GB, 480, "archive", 1],
  [`${U}\\Documents\\papers.pdf`, 3.3 * GB, 130, "doc", 2600],
  [`${U}\\Documents\\Virtual Machines\\test.vhdx`, 31 * GB, 540, "data", 1],
  [`${U}\\Desktop\\misc.docx`, 1.1 * GB, 7, "doc", 90],
];
const G = "D:";
const play = [
  ...["Starfall", "Deep Rail", "Ember Keep", "Harbour Tales", "Night Drift", "Tiny Farm"].map((n, i) => [`${G}\\games\\${n}\\data.pak`, [96, 71, 54, 38, 22, 3][i] * GB, [12, 210, 640, 900, 380, 30][i], "game", [40, 60, 30, 25, 18, 61000][i]]),
  ...range(7, (y) => range(4, (e) => [`${G}\\photos\\${2019 + y}\\${["spring", "sea", "snow", "party"][e]}\\raw.cr3`, (1.2 + y * 0.55) * GB * wobble(y * 4 + e), 2550 - y * 365 - e * 80, "image", 220])).flat(),
  ...range(5, (i) => [`${G}\\video-projects\\clip-${i + 1}\\footage.mov`, [41, 18, 26, 9, 33][i] * GB, [900, 610, 300, 45, 8][i], "video", 60]),
  ...range(5, (i) => [`${G}\\video-projects\\clip-${i + 1}\\render\\out.mp4`, [6, 3, 12, 2, 5][i] * GB, [880, 600, 280, 40, 6][i], "video", 4]),
  ...range(4, (i) => [`${G}\\backup\\laptop-${["2023-02", "2024-01", "2025-03", "2026-06"][i]}.zip`, [28, 34, 47, 52][i] * GB, [1420, 1090, 640, 200][i], "archive", 1]),
  [`${G}\\music\\albums.flac`, 46 * GB, 800, "audio", 5100],
  [`${G}\\ebooks\\library.epub`, 6 * GB, 500, "doc", 4200],
  [`${G}\\tools\\portable.exe`, 3 * GB, 150, "exec", 900],
];
const W = "W:";
const work = [
  ...range(6, (i) => [`${W}\\models\\base-${["a", "b", "c", "d", "e", "f"][i]}\\weights.bin`, [67, 38, 38, 15, 9, 4][i] * GB, [40, 300, 290, 520, 700, 90][i], "data", 3]),
  ...range(4, (p) => range(5, (i) => [`${W}\\runs\\${["draft", "large", "ablation", "final"][p]}\\step-${(i + 1) * 500}.ckpt`, [3, 9, 1.2, 8][p] * GB, [200, 70, 45, 9][p] + (5 - i) * 6, "data", 1])).flat(),
  ...range(4, (p) => [`${W}\\runs\\${["draft", "large", "ablation", "final"][p]}\\events\\log.txt`, [0.4, 2.2, 6.5, 0.9][p] * GB, [200, 70, 45, 9][p], "doc", [40, 200, 9000, 60][p]]),
  [`${W}\\datasets\\images\\train.tar`, 82 * GB, 410, "archive", 12],
  [`${W}\\datasets\\images\\extracted\\img.jpg`, 91 * GB, 400, "image", 1300000],
  [`${W}\\datasets\\audio\\speech.flac`, 27 * GB, 260, "audio", 90000],
  [`${W}\\datasets\\text\\corpus.jsonl`, 19 * GB, 33, "data", 800],
  [`${W}\\docker\\data.vhdx`, 63 * GB, 1, "data", 1],
  ...["py310", "py312", "tools"].map((n, i) => [`${W}\\envs\\${n}\\site.bin`, [14, 11, 5][i] * GB, [420, 20, 610][i], "code", [31000, 28000, 9000][i]]),
  [`${W}\\cache\\hub\\blobs.bin`, 44 * GB, 28, "data", 260],
  [`${W}\\cache\\build\\objects.o`, 13 * GB, 5, "code", 74000],
  ...range(8, (i) => [`${W}\\exports\\report-${2026}-${String(i + 1).padStart(2, "0")}.zip`, 1.6 * GB * wobble(i), 350 - i * 40, "archive", 1]),
];
/** 四周前：小于四周的东西那时小一些或者还没有，另有几样后来删了。 */
const before = (now, gone, grown) => [...now.filter(([p]) => !grown.some(([x, k]) => k === 0 && p.startsWith(x))).map(([p, b, days, ...more]) => { const g = grown.find(([x]) => p.startsWith(x)); return [p, b * (g ? g[1] : 1), Math.max(0, days - 28), ...more]; }), ...gone];

const CLEAN = { "SoftwareDistribution\\*": "Windows 更新的下载", "Package Cache": "安装包缓存", Cache: "浏览器缓存", Temp: "临时文件", "pip\\*": "Python 下载缓存", caches: "Gradle 缓存", registry: "Cargo 下载缓存", node_modules: "npm 依赖", target: "Rust 编译产物", cache: "缓存", "envs\\*": "Python 虚拟环境" };
const DRIVES = [
  { path: "C:\\", label: "系统", total: 476 * GB, free: 38 * GB },
  { path: "D:\\", label: "资料", total: 1863 * GB, free: 905 * GB },
  { path: "W:\\", label: "工作", total: 931 * GB, free: 142 * GB },
];
const RULES = { cleanup: CLEAN };

/** 一份盘和它四周前的快照；`scan_id` 写哪个答哪个，别的照程序那样说不认得。 */
function pair(root, files, gone, grown) {
  const [now, then] = [diskOf(root, files, RULES), diskOf(root, before(files, gone, grown), RULES)];
  const saved = new Date((NOW - 28 * 86400) * 1000).toISOString();
  const of = { "scan-now": now, "scan-then": then };
  const tools = Object.fromEntries(Object.keys(now.tools).map((name) => [name, { run: (a = {}) => {
    const id = a.scan_id ?? "scan-now";
    if (!of[id]) throw Object.assign(new Error(`unknown scan: ${id}`), { code: "UNKNOWN_SCAN" });
    // （最上层写成 `C:\`，造的盘里是 `C:`）
    const fix = (p) => (typeof p === "string" ? p.replace(/\\$/, "") : p);
    const said = of[id].tools[name].run({ ...a, ...(a.path !== undefined && { path: fix(a.path) || root }) });
    return JSON.parse(JSON.stringify(said), (_, v) => (v === root ? `${root}\\` : v));
  } }]));
  tools.list_drives = { run: () => ({ drives: DRIVES.map((d) => ({ ...d, used: d.total - d.free, used_percent: Math.round((1000 * (d.total - d.free)) / d.total) / 10 })) }) };
  tools.list_scans = { run: () => ({ scans: [{ scan_id: "scan-now", state: "done", roots: [`${root}\\`], finished_at: new Date(NOW * 1000).toISOString() }, { scan_id: "scan-then", state: "done", roots: [`${root}\\`], finished_at: saved, snapshot: { created_at: saved } }] }) };
  tools.list_snapshots = { run: () => ({ snapshots: [] }) };
  return { tools, HOME: `${root}\\` };
}

export const MIXED = {
  系统盘: pair("C:", home, [["C:\\Windows.old\\old.dll", 22 * GB, 60, "exec", 81000]], [[`${U}\\code\\engine`, 0.45], [`${U}\\AppData\\Local\\Chat`, 0.8], [`${U}\\AppData\\Local\\Temp`, 0], [`${U}\\Videos\\screen-1`, 0]]),
  资料盘: pair(G, play, [[`${G}\\games\\Lost Coast\\data.pak`, 63 * GB, 500, "game", 44]], [[`${G}\\games\\Starfall`, 0.7], [`${G}\\video-projects\\clip-5`, 0]]),
  工作盘: pair(W, work, [[`${W}\\runs\\first-try\\step-1.ckpt`, 48 * GB, 150, "data", 6]], [[`${W}\\runs\\final`, 0], [`${W}\\docker`, 0.75], [`${W}\\cache\\build`, 0.4], [`${W}\\models\\base-f`, 0]]),
};
/** 每份问什么：先放开了问，再追问两三句。 */
export const TALKS = {
  系统盘: ["分析一下", "跟四周前比，变化在哪？", "代码相关的到底占了多少，藏在哪几层？", "哪些又大又久没碰过？"],
  资料盘: ["帮我看看这个盘", "照片和视频这些年是怎么攒起来的？", "三个盘哪个最紧，东西该往哪挪？"],
  工作盘: ["分析一下空间都去哪了", "这一个月多出来的是什么，少掉的又是什么？", "是不是几个文件就占了大头？", "清掉没用的能剩多少？"],
};
