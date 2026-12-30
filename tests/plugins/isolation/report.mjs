// 验收的结果，过的、没过的、没做的各数各的。没做的要有说法：写在名单里（cannot.mjs）的才算应该，别的算没过，免得
// 一组悄悄没做、最后还写着「全部通过」（安全审查第五十一轮：Linux 的 Tauri 上三组一直没做，没有人看出来）。

export class Report {
  passed = 0;
  problems = [];
  /** 没做的：哪一组（`hover`）或哪一项（`files：拖文件`），和为什么。 */
  skipped = new Map();
  ran = new Set();

  /** `cannot`：这个外壳、这个系统上真做不了的，名字 → 为什么；`{ why, sometimes: true }` 是看机器的，做成了也对。
   *  `partial`：本机随手跑几组时用，不在名单里的也只说一声（CI 上不认）。 */
  constructor(cannot = {}, { partial = false, ci = !!process.env.CI, log = console.log } = {}) {
    this.cannot = new Map(Object.entries(cannot).map(([what, why]) => [what, typeof why === "string" ? { why } : why]));
    this.partial = partial && !ci;
    this.log = log;
  }

  fine(text) {
    this.passed++;
    this.log(`✓ ${text}`);
  }

  wrong(text) {
    this.problems.push(text);
    this.log(`✗ ${text}`);
  }

  /** 这一组，或者这一组里的一项，没做。`why`：这一次为什么；在名单里的用名单上的说法。 */
  skip(what, why = "") {
    if (this.skipped.has(what)) return;
    const known = this.cannot.get(what);
    this.skipped.set(what, known?.why ?? why);
    if (known) this.log(`· ${what}：没做，${known.why}`);
    else if (this.partial) this.log(`· ${what}：没做，${why}`);
    else this.wrong(`${what}：没做，${why}。真做不了就写进 cannot.mjs`);
  }

  /** 名单里说整组都做不了的：记下来，不用跑了。 */
  given(test) {
    if (!this.cannot.has(test) || this.cannot.get(test).sometimes) return false;
    this.skip(test);
    return true;
  }

  /** 跑一组：一声不吭的不算过。 */
  async group(test, run) {
    const said = () => this.passed + this.problems.length + this.skipped.size;
    const before = said();
    this.ran.add(test);
    try {
      return await run();
    } catch (e) {
      this.wrong(`${test}：${e.stack ?? e}`);
    } finally {
      if (said() === before) this.wrong(`${test}：跑完了，什么都没有说`);
    }
  }

  /** 最后一行，和算不算通过。名单上写着做不了、这次却做了的，名单要改。 */
  finish() {
    for (const [what, { sometimes }] of this.cannot) {
      const [test, item] = what.split("：");
      const whole = item !== undefined && this.skipped.has(test);
      if (this.ran.has(test) && !sometimes && !whole && !this.skipped.has(what)) this.wrong(`${what}：cannot.mjs 里写着做不了，这次却做了，名单要改`);
    }
    const all = [...this.skipped.keys()];
    const [groups, items] = [all.filter((w) => !w.includes("：")), all.filter((w) => w.includes("："))];
    const parts = [
      this.problems.length && `${this.problems.length} 项没过`,
      `过 ${this.passed} 项`,
      groups.length && `跳过 ${groups.length} 组：${groups.join("、")}`,
      items.length && `跳过 ${items.length} 项：${items.join("、")}`,
    ].filter(Boolean);
    return { ok: !this.problems.length, text: all.length || this.problems.length ? parts.join("，") : `全部通过，${this.passed} 项` };
  }
}
