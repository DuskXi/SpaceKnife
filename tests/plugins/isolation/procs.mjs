// 进程快照：每个进程的父进程、CPU 秒数、内存、种类（Chromium 的 --type、WebKit 的进程名）。
import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { promisify } from "node:util";

const run = promisify(execFile);

export async function processes() {
  if (process.platform === "win32") {
    const ps = "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CommandLine,KernelModeTime,UserModeTime,WorkingSetSize,PrivatePageCount | Where-Object { $_.Name -match 'msedgewebview2|electron|spaceknife' } | ForEach-Object { '{0}|{1}|{2}|{3}|{4}|{5}' -f $_.ProcessId,$_.ParentProcessId,$_.Name,(($_.KernelModeTime+$_.UserModeTime)/1e7),$_.PrivatePageCount,([regex]::Match([string]$_.CommandLine,'--type=([\\w.-]+)').Groups[1].Value + ' ' + [regex]::Match([string]$_.CommandLine,'--renderer-client-id=(\\d+)').Groups[1].Value) }";
    const { stdout } = await run("powershell.exe", ["-NoProfile", "-Command", ps], { windowsHide: true, maxBuffer: 1 << 24 });
    return stdout.split(/\r?\n/).filter(Boolean).map((l) => {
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
    const cs = `using System;using System.Text;using System.Runtime.InteropServices;public static class W{public delegate bool F(IntPtr h,IntPtr l);[DllImport("user32.dll")]public static extern bool EnumWindows(F f,IntPtr l);[DllImport("user32.dll")]public static extern int GetClassName(IntPtr h,StringBuilder s,int n);[DllImport("user32.dll")]public static extern bool IsWindowVisible(IntPtr h);public static int Count(){int n=0;EnumWindows((h,l)=>{var s=new StringBuilder(64);GetClassName(h,s,64);if(s.ToString()=="#32770"&&IsWindowVisible(h))n++;return true;},IntPtr.Zero);return n;}}`;
    const { stdout } = await run("powershell.exe", ["-NoProfile", "-Command", `Add-Type '${cs}'; [W]::Count()`]);
    return Number(stdout.trim());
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
