// 「时间不随长度的平方涨」怎么量：同一种写法量两个长度，长的是短的四倍，看慢了几倍。直线的是 4 倍，平方的是 16 倍，
// 超过 8 倍算平方。（只长一倍的话，直线 2 倍、平方 4 倍，挨得太近：真的平方写法也量出过 2.9 倍。）
//
// 不掐秒：CI 的机器慢好多倍，又和别的测试同时跑，线性的也会超（`![](` 重复 4.8 万字，本机 70 毫秒，GitHub 上 1.5 秒）。
// 也不看钟上的倍数：短的那次可能一口气跑完，长的那次中途被别的进程抢走几回。量的是这个线程用掉的处理器时间，被抢走的不算。

/** Windows 上处理器时间 16 毫秒才跳一次，要攒久一点才准。 */
const ENOUGH = process.platform === "win32" ? 150 : 40;
/** 长的那次比这还快（毫秒）就不用量了：再怎么涨也卡不住谁。 */
const FAST = 10;
/** 短的那次要这么久（毫秒），就是卡死了，长的不用再试。这么宽，慢 20 倍的机器也碰不到。 */
const STUCK = 20_000;

/** 做一遍要多少处理器时间（毫秒）：反复做，攒够了再平均。 */
async function cost(f, enough) {
  let [n, used] = [0, 0];
  const from = process.threadCpuUsage();
  do {
    await f();
    n++;
    const { user, system } = process.threadCpuUsage(from);
    used = (user + system) / 1000;
  } while (used < enough);
  return used / n;
}

/** 慢了几倍：`short` 做短的，`long` 做四倍长的。看着像平方的再量几遍，一遍比一遍久，取最小的。 */
export async function growth(short, long, tries = 4) {
  if ((await cost(short, 0)) > STUCK) return Infinity;
  const began = performance.now();
  await long();
  if (performance.now() - began < FAST) return 0;
  let least = Infinity;
  for (let enough = ENOUGH, k = 0; k < tries && least > SQUARE; k++, enough *= 2) {
    const one = await cost(short, enough);
    least = Math.min(least, (await cost(long, enough)) / one);
  }
  return least;
}

/** 超过这么多倍就算平方。 */
export const SQUARE = 8;
