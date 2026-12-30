// 图：真的屏幕（Xvfb 放在文件里的画面，主界面和插件的页面叠在一起，和人看到的一样）和网页自己的截图，拿来比颜色。

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateSync, inflateSync } from "node:zlib";

/** 一张图，每个点四个字节（红绿蓝和不透明）。 */
export class Picture {
  constructor(width, height, data) {
    Object.assign(this, { width, height, data });
  }

  /** `[x, y, width, height]` 里每个点的颜色，每隔 `step` 个取一个；在图外面的不算。 */
  *points([x, y, w, h], step = 3) {
    for (let j = Math.max(0, Math.round(y)); j < Math.min(this.height, y + h); j += step)
      for (let i = Math.max(0, Math.round(x)); i < Math.min(this.width, x + w); i += step) {
        const at = (j * this.width + i) * 4;
        yield [this.data[at], this.data[at + 1], this.data[at + 2]];
      }
  }

  /** 和另一张差多少（每个颜色 0 到 255，取平均）：这张的 `rect` 对着那张的同样大小、左上角在 `at` 的一块。 */
  differs(other, rect, at = rect) {
    const [a, b] = [[...this.points(rect)], [...other.points([at[0], at[1], rect[2], rect[3]])]];
    if (!a.length || a.length !== b.length) return Infinity;
    let sum = 0;
    for (let i = 0; i < a.length; i++) for (let k = 0; k < 3; k++) sum += Math.abs(a[i][k] - b[i][k]);
    return Math.round((sum / a.length / 3) * 10) / 10;
  }

  /** 一块的颜色有多浓（最强和最弱的颜色差多少，取平均）：蒙上一层就淡了。 */
  chroma(rect) {
    const all = [...this.points(rect)];
    return all.length ? Math.round(all.reduce((sum, p) => sum + Math.max(...p) - Math.min(...p), 0) / all.length) : 0;
  }

  /** 一块平均是什么颜色。 */
  mean(rect) {
    const all = [...this.points(rect)];
    return [0, 1, 2].map((k) => all.reduce((sum, p) => sum + p[k], 0) / (all.length || 1));
  }

  png() {
    const rows = Buffer.alloc((this.width * 4 + 1) * this.height);
    for (let y = 0; y < this.height; y++) this.data.copy(rows, y * (this.width * 4 + 1) + 1, y * this.width * 4, (y + 1) * this.width * 4);
    const part = (type, body) => {
      const b = Buffer.concat([Buffer.alloc(4), Buffer.from(type), body, Buffer.alloc(4)]);
      b.writeUInt32BE(body.length, 0);
      b.writeUInt32BE(crc32(b.subarray(4, -4)), b.length - 4);
      return b;
    };
    const head = Buffer.alloc(13);
    head.writeUInt32BE(this.width, 0);
    head.writeUInt32BE(this.height, 4);
    head.set([8, 6, 0, 0, 0], 8);
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), part("IHDR", head), part("IDAT", deflateSync(rows)), part("IEND", Buffer.alloc(0))]);
  }
}

/** 网页的截图（PNG，每种颜色 8 位，不隔行：两种浏览器内核给的都是这样）。 */
export function fromPng(bytes) {
  const [width, height, depth, kind, , , interlace] = [bytes.readUInt32BE(16), bytes.readUInt32BE(20), ...bytes.subarray(24, 29)];
  const each = { 2: 3, 6: 4 }[kind];
  if (depth !== 8 || !each || interlace) throw new Error(`没见过的 PNG：${depth} 位，第 ${kind} 种`);
  const parts = [];
  for (let at = 8; at < bytes.length; at += bytes.readUInt32BE(at) + 12) if (bytes.toString("latin1", at + 4, at + 8) === "IDAT") parts.push(bytes.subarray(at + 8, at + 8 + bytes.readUInt32BE(at)));
  const raw = inflateSync(Buffer.concat(parts));
  const line = width * each;
  const data = Buffer.alloc(width * height * 4, 255);
  let above = Buffer.alloc(line);
  for (let y = 0; y < height; y++) {
    const from = y * (line + 1);
    const [filter, row] = [raw[from], Buffer.from(raw.subarray(from + 1, from + 1 + line))];
    for (let i = 0; i < line; i++) {
      const [a, b, c] = [i >= each ? row[i - each] : 0, above[i], i >= each ? above[i - each] : 0];
      const p = a + b - c;
      const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
      row[i] += [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter];
    }
    for (let x = 0; x < width; x++) row.copy(data, (y * width + x) * 4, x * each, x * each + each);
    above = row;
  }
  return new Picture(width, height, data);
}

/** Xvfb 用 `-fbdir <SKP_SCREEN>` 起的，屏幕就在这个文件里（XWD 格式）。没有是 null。 */
export function screen() {
  const file = join(process.env.SKP_SCREEN ?? "", "Xvfb_screen0");
  if (!process.env.SKP_SCREEN || !existsSync(file)) return null;
  const b = readFileSync(file);
  const at = (n) => b.readUInt32BE(n * 4);
  const [head, width, height, order, bits, line, colors] = [at(0), at(4), at(5), at(7), at(11), at(12), at(19)];
  if (bits !== 32) throw new Error(`屏幕一个点 ${bits} 位，只认 32 位`);
  const from = head + colors * 12;
  const data = Buffer.alloc(width * height * 4, 255);
  // （一个点是一个数：高位在后的时候，字节的次序是蓝绿红）
  const [r, g, bl] = order ? [1, 2, 3] : [2, 1, 0];
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [s, d] = [from + y * line + x * 4, (y * width + x) * 4];
      data[d] = b[s + r];
      data[d + 1] = b[s + g];
      data[d + 2] = b[s + bl];
    }
  return new Picture(width, height, data);
}
