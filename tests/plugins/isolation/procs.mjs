// 进程快照：每个进程的父进程、CPU 秒数、内存、种类（Chromium 的 --type、WebKit 的进程名）。
import { execFile, spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Windows：一个常驻的 PowerShell，问一次答一次。整套验收要问几百次，每次新起一个太重。它和窗口在同一个
 *  （隐藏的）桌面上；这边一退出，它读到输入的末尾，也就退出。 */
const HELPER = String.raw`
Add-Type 'using System;using System.Text;using System.Runtime.InteropServices;public static class W{public delegate bool F(IntPtr h,IntPtr l);[DllImport("user32.dll")]public static extern bool EnumWindows(F f,IntPtr l);[DllImport("user32.dll")]public static extern int GetClassName(IntPtr h,StringBuilder s,int n);[DllImport("user32.dll")]public static extern bool IsWindowVisible(IntPtr h);public static int Count(){int n=0;EnumWindows((h,l)=>{var s=new StringBuilder(64);GetClassName(h,s,64);if(s.ToString()=="#32770"&&IsWindowVisible(h))n++;return true;},IntPtr.Zero);return n;}}'
while (($ask = [Console]::In.ReadLine()) -ne $null) {
  try {
    if ($ask -eq 'dialogs') { [Console]::Out.WriteLine([W]::Count()) }
    else {
      Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CommandLine,KernelModeTime,UserModeTime,PrivatePageCount | Where-Object { $_.Name -match 'msedgewebview2|electron|spaceknife' } | ForEach-Object {
        $c = [string]$_.CommandLine
        [Console]::Out.WriteLine(('{0}|{1}|{2}|{3}|{4}|{5} {6}' -f $_.ProcessId,$_.ParentProcessId,$_.Name,(($_.KernelModeTime+$_.UserModeTime)/1e7),$_.PrivatePageCount,[regex]::Match($c,'--type=([\w.-]+)').Groups[1].Value,[regex]::Match($c,'--renderer-client-id=(\d+)').Groups[1].Value))
      }
    }
  } catch { [Console]::Out.WriteLine('! ' + $_) }
  [Console]::Out.WriteLine('.')
}`;
let helper = null;
let queue = Promise.resolve();
/** 它答的几行；30 秒没有答就算它坏了，不再起第二个。 */
function ask(what) {
  const mine = queue.then(
    () =>
      new Promise((ok, no) => {
        if (!helper) {
          const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", HELPER], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
          helper = { child, text: "", done: null, dead: null };
          const died = (why) => ((helper.dead = new Error(`量进程的小进程退出了：${why}`)), helper.done?.());
          child.on("error", (e) => died(e.message));
          child.on("exit", (code) => died(code));
          child.stdin.on("error", () => undefined);
          child.stdout.setEncoding("utf8").on("data", (t) => ((helper.text += t), helper.done?.()));
          for (const x of [child, child.stdin, child.stdout]) x.unref?.(); // 不拦着这边退出
        }
        if (helper.dead) return no(helper.dead);
        const late = setTimeout(() => ((helper.dead = new Error("量进程的小进程 30 秒没有答")), helper.child.stdin.end(), helper.done()), 30_000);
        helper.done = () => {
          const end = /(^|\n)\.\r?\n/.exec(helper.text);
          if (!end && !helper.dead) return;
          clearTimeout(late);
          helper.done = null;
          if (!end) return no(helper.dead);
          const lines = helper.text.slice(0, end.index).split(/\r?\n/).filter(Boolean);
          helper.text = helper.text.slice(end.index + end[0].length);
          const bad = lines.find((l) => l.startsWith("! "));
          return bad ? no(new Error(bad.slice(2))) : ok(lines);
        };
        helper.child.stdin.write(`${what}\n`);
      }),
  );
  queue = mine.catch(() => undefined);
  return mine;
}

export async function processes() {
  if (process.platform === "win32") {
    return (await ask("processes")).map((l) => {
      const [pid, ppid, name, cpu, mem, type] = l.split("|");
      return { pid: +pid, ppid: +ppid, name, cpu: +Number(cpu).toFixed(2), mb: Math.round(+mem / 1048576), type: type.trim() };
    });
  }
  if (process.platform === "linux") {
    const out = [];
    for (const d of readdirSync("/proc")) {
      if (!/^\d+$/.test(d)) continue;
      try {
        const stat = readFileSync(`/proc/${d}/stat`, "utf8");
        const rest = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
        const cmd = readFileSync(`/proc/${d}/cmdline`, "utf8").split("\0");
        out.push({ pid: +d, ppid: +rest[1], name: stat.slice(stat.indexOf("(") + 1, stat.lastIndexOf(")")), cpu: (+rest[11] + +rest[12]) / 100, mb: Math.round((+rest[21] * 4096) / 1048576), type: /--type=([\w.-]+)/.exec(cmd.join(" "))?.[1] ?? "" });
      } catch {}
    }
    return out;
  }
  const { stdout } = await run("ps", ["-axo", "pid=,ppid=,time=,rss=,comm="]);
  return stdout.split("\n").filter(Boolean).map((l) => {
    const m = /^\s*(\d+)\s+(\d+)\s+([\d:.]+)\s+(\d+)\s+(.*)$/.exec(l);
    const cpu = m[3].split(":").reduce((a, b) => a * 60 + Number(b), 0);
    return { pid: +m[1], ppid: +m[2], name: m[5].split("/").pop(), cpu, mb: Math.round(+m[4] / 1024), type: "" };
  });
}

/** 这个桌面上的窗口数：多出来的就是系统的对话框（Windows 只数对话框类的，Linux 数全部看得见的）。 */
export async function dialogs() {
  if (process.platform === "win32") {
    return Number((await ask("dialogs"))[0]);
  }
  const { stdout } = await run("xdotool", ["search", "--onlyvisible", "--name", "."]).catch(() => ({ stdout: "" }));
  return stdout.split("\n").filter(Boolean).length;
}

/** root 和它的全部子孙；macOS 的 WebKit 进程由 launchd 拉起，按名字算进来。 */
export function tree(all, root) {
  const keep = new Set([root]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of all) if (!keep.has(p.pid) && keep.has(p.ppid)) keep.add(p.pid), (grew = true);
  }
  return all.filter((p) => keep.has(p.pid) || (process.platform === "darwin" && p.name.startsWith("com.apple.WebKit")));
}
