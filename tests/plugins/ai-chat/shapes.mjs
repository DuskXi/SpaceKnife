// 六种样子差得很远的盘（全是造的），看「看相」和选的图是不是跟着数据走：core/traits.js、open.js。
// 一个文件写成 [路径, 大小, 几天前改过, 类别, 几个文件]，工具照 disk.mjs 那样答。

import { diskOf } from "./disk.mjs";

const GB = 2 ** 30;
const MB = 2 ** 20;
/** 有零有整，但每次都一样。 */
const wobble = (i) => 0.8 + ((i * 7919) % 41) / 100;
const range = (n, f) => Array.from({ length: n }, (_, i) => f(i));

const P = "D:\\work";
const V = "D:\\photos";
const L = "C:\\Users\\lenny\\Downloads";
const M = "E:\\vm";
const S = "D:\\srv";
const G = "F:\\games";

export const SHAPES = {
  相近的项目: diskOf(P, range(9, (i) => {
    const at = `${P}\\run-${String(i + 1).padStart(2, "0")}`;
    return [[`${at}\\checkpoints\\last.ckpt`, 6 * GB * wobble(i), 20 + i * 25, "data", 6], [`${at}\\cache\\blocks.bin`, 3.4 * GB * wobble(i + 3), 20 + i * 25, "cache", 40], [`${at}\\dataset\\train.tar`, 2.1 * GB, 300, "archive", 1], [`${at}\\src\\main.py`, 2 * MB, 15 + i * 25, "code", 60]];
  }).flat()),
  照片库: diskOf(V, range(8, (y) => range(6, (e) => [[`${V}\\${2019 + y}\\${["春游", "生日", "海边", "雪山", "毕业", "聚会"][e]}\\raw.cr3`, 2.2 * GB * wobble(y * 6 + e), 2700 - y * 365 - e * 50, "image", 90], [`${V}\\${2019 + y}\\${["春游", "生日", "海边", "雪山", "毕业", "聚会"][e]}\\jpg.jpg`, 0.5 * GB * wobble(y + e), 2700 - y * 365 - e * 50, "image", 140]]).flat()).flat().map((f) => [f[0], f[1], Math.max(3, f[2]), f[3], f[4]])),
  下载文件夹: diskOf(L, [
    ...range(26, (i) => [`${L}\\setup-${["office", "driver", "game", "editor", "player", "tool"][i % 6]}-${i}.exe`, 180 * MB * wobble(i) * (1 + (i % 4)), 380 + i * 31, "exe", 1]),
    ...range(14, (i) => [`${L}\\backup-${i}.zip`, 420 * MB * wobble(i + 9), 420 + i * 40, "archive", 1]),
    ...range(18, (i) => [`${L}\\文档 ${i}.pdf`, 6 * MB * wobble(i), 200 + i * 22, "doc", 1]),
    ...range(7, (i) => [`${L}\\video-${i}.mp4`, 700 * MB * wobble(i), 500 + i * 60, "video", 1]),
  ]),
  巨大的虚拟磁盘: diskOf(M, [[`${M}\\linux\\ext4.vhdx`, 412 * GB, 1, "disk", 1], [`${M}\\linux\\config.json`, 4096, 60, "config", 1], [`${M}\\windows\\test.vhdx`, 38 * GB, 210, "disk", 1], [`${M}\\iso\\server.iso`, 5.2 * GB, 600, "archive", 1], [`${M}\\notes.txt`, 4096, 30, "doc", 1]], { total: 512 * GB, free: 21 * GB }),
  越堆越多的日志: diskOf(S, [...range(118, (i) => [`${S}\\logs\\app-${String(i).padStart(3, "0")}.log`, 0.9 * GB * wobble(i), i + 1, "log", 1]), ...range(5, (i) => [`${S}\\logs\\old-${i}.log`, 0.5 * GB, 200 + i * 60, "log", 1]), [`${S}\\bin\\server.exe`, 90 * MB, 240, "exe", 12], [`${S}\\db\\data.mdf`, 9 * GB, 1, "data", 1]]),
  游戏库: diskOf(G, [
    ...["Starfall", "Deep Rail", "Ember Keep", "Tiny Farm", "Old Harbour", "Night Drift"].flatMap((n, i) => [[`${G}\\${n}\\data.pak`, [96, 71, 54, 3, 38, 22][i] * GB, [12, 200, 480, 30, 900, 640][i], "game", 14], [`${G}\\${n}\\bin\\game.exe`, 0.3 * GB, [12, 200, 480, 30, 900, 640][i], "exe", 3]]),
    [`${G}\\Tiny Farm\\mods\\all.lua`, 0.4 * GB, 30, "code", 61000],
  ], { total: 1000 * GB, free: 690 * GB, cleanup: [] }),
};
