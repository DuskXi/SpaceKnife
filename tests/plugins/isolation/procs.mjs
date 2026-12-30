// 进程快照：每个进程的父进程、CPU 秒数、内存、种类（Chromium 的 --type、WebKit 的进程名）。
import { execFile, spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { promisify } from "node:util";

import * as mac from "./mac.mjs";

const run = promisify(execFile);

/** Windows：一个常驻的 PowerShell，问一次答一次。整套验收要问几百次，每次新起一个太重。它和窗口在同一个
 *  （隐藏的）桌面上；这边一退出，它读到输入的末尾，也就退出。 */
const HELPER = String.raw`
Add-Type 'using System;using System.Text;using System.Runtime.InteropServices;public static class W{public delegate bool F(IntPtr h,IntPtr l);[DllImport("user32.dll")]public static extern bool EnumWindows(F f,IntPtr l);[DllImport("user32.dll")]public static extern int GetClassName(IntPtr h,StringBuilder s,int n);[DllImport("user32.dll")]public static extern bool IsWindowVisible(IntPtr h);[StructLayout(LayoutKind.Sequential)]public struct P{public int x,y;}[DllImport("user32.dll")]static extern IntPtr ChildWindowFromPointEx(IntPtr h,P p,uint f);[DllImport("user32.dll")]static extern int MapWindowPoints(IntPtr f,IntPtr t,ref P p,uint n);[StructLayout(LayoutKind.Sequential)]public struct R{public int l,t,r,b;}[StructLayout(LayoutKind.Sequential)]public struct G{public int size,flags;public IntPtr active,focus,capture,menu,move,caret;public R rc;}
[DllImport("user32.dll")]static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);[DllImport("user32.dll")]static extern int GetWindowTextLength(IntPtr h);[DllImport("user32.dll")]static extern bool GetWindowRect(IntPtr h,out R r);[DllImport("user32.dll")]static extern bool GetClientRect(IntPtr h,out R r);[DllImport("user32.dll")]static extern bool SetWindowPos(IntPtr h,IntPtr a,int x,int y,int w,int t,uint f);[DllImport("user32.dll")]static extern bool ShowWindow(IntPtr h,int n);[DllImport("user32.dll")]static extern bool GetGUIThreadInfo(uint t,ref G g);[DllImport("user32.dll")]static extern bool PostMessage(IntPtr h,uint m,IntPtr w,IntPtr l);[DllImport("user32.dll")]static extern IntPtr SendMessage(IntPtr h,uint m,IntPtr w,IntPtr l);[DllImport("user32.dll")]static extern uint MapVirtualKey(uint k,uint t);[DllImport("user32.dll")]static extern bool AttachThreadInput(uint a,uint b,bool on);[DllImport("kernel32.dll")]static extern uint GetCurrentThreadId();[DllImport("user32.dll")]static extern IntPtr SetActiveWindow(IntPtr h);[DllImport("user32.dll")]static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);[DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern IntPtr CreateWindowEx(uint e,string c,string n,uint s,int x,int y,int w,int h,IntPtr p,IntPtr m,IntPtr i,IntPtr d);
static IntPtr other;static IntPtr Top(uint pid){IntPtr best=IntPtr.Zero;int most=-1;EnumWindows((h,l)=>{uint p;GetWindowThreadProcessId(h,out p);if(p==pid&&IsWindowVisible(h)&&GetWindowTextLength(h)>0){R r;GetWindowRect(h,out r);int a=(r.r-r.l)*(r.b-r.t);if(a>most){most=a;best=h;}}return true;},IntPtr.Zero);return best;}
public static string Do(string[] a){SetThreadDpiAwarenessContext((IntPtr)(-4));var h=Top(uint.Parse(a[1]));if(h==IntPtr.Zero)return "! no window";uint p;uint t=GetWindowThreadProcessId(h,out p);
if(a[2]=="size")SetWindowPos(h,IntPtr.Zero,20,20,int.Parse(a[3]),int.Parse(a[4]),0x14);
if(a[2]=="show")ShowWindow(h,int.Parse(a[3]));
if(a[2]=="away"||a[2]=="back"){if(other==IntPtr.Zero)other=CreateWindowEx(0,"STATIC","other",0x90000000,0,0,50,50,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero,IntPtr.Zero);uint me=GetCurrentThreadId();AttachThreadInput(me,t,true);SetActiveWindow(a[2]=="away"?other:h);AttachThreadInput(me,t,false);}
if(a[2]=="click"){var at=h;var q=new P{x=int.Parse(a[3]),y=int.Parse(a[4])};for(;;){var b=ChildWindowFromPointEx(at,q,5);if(b==IntPtr.Zero||b==at)break;MapWindowPoints(at,b,ref q,1);at=b;}IntPtr w=new IntPtr(q.y<<16|(q.x&0xffff));PostMessage(at,0x200,IntPtr.Zero,w);PostMessage(at,0x201,(IntPtr)1,w);PostMessage(at,0x202,IntPtr.Zero,w);}
if(a[2]=="clicked"){SendMessage(h,6,(IntPtr)2,IntPtr.Zero);}
var g=new G();g.size=Marshal.SizeOf(typeof(G));GetGUIThreadInfo(t,ref g);var s=new StringBuilder(64);if(g.focus!=IntPtr.Zero)GetClassName(g.focus,s,64);
if(a[2]=="key"&&g.focus!=IntPtr.Zero)for(int i=3;i<a.Length;i++){uint k=uint.Parse(a[i]);long c=MapVirtualKey(k,0)<<16|(k==0x2E?1L<<24:0)|1;PostMessage(g.focus,0x100,(IntPtr)k,new IntPtr(c));PostMessage(g.focus,0x101,(IntPtr)k,new IntPtr(c|0xC0000000L));}
R z;GetClientRect(h,out z);return z.r+" "+z.b+" "+s;}
public static int Count(){int n=0;EnumWindows((h,l)=>{var s=new StringBuilder(64);GetClassName(h,s,64);if(s.ToString()=="#32770"&&IsWindowVisible(h))n++;return true;},IntPtr.Zero);return n;}}'
while (($ask = [Console]::In.ReadLine()) -ne $null) {
  try {
    if ($ask -eq 'dialogs') { [Console]::Out.WriteLine([W]::Count()) }
    elseif ($ask -like 'window *') { [Console]::Out.WriteLine([W]::Do($ask.Split(' '))) }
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

/** 程序的主窗口：`look`；`size` 宽 高；`max`、`min`、`restore`；`away` 切到别的窗口、`back` 切回来，`clicked` 用鼠标点着
 *  主界面回来；`key` 按几下键（字母、数字、Delete、F9），交给这时有键盘的那一个。答窗口里面多大，Windows 上还有键盘在谁
 *  手里（窗口类的名字）。没有办法的系统是 null。`click` 点窗口里面的一处（真的像素）：键盘跟着过去，调试口造的点击不会。
 *  Linux 上（xdotool）窗口是真的切换、键和鼠标是真的。Windows 的隐藏桌面上没有「在前台」：在同一个输入队列里换活动窗口，
 *  程序收到的消息一样；鼠标点不到，`clicked` 只发一条「被点着激活」。 */
export async function mainWindow(pid, what, ...more) {
  if (process.platform === "win32") {
    const show = { max: "show 3", min: "show 6", restore: "show 9" }[what];
    if (what === "key") more = more.map((k) => ({ Delete: 0x2e, F9: 0x78 })[k] ?? k.toUpperCase().charCodeAt(0));
    const [w, h, ...focus] = (await ask(`window ${pid} ${show ?? [what, ...more].join(" ")}`))[0].trim().split(" ");
    return { width: +w, height: +h, focus: focus.join(" ") };
  }
  if (process.platform !== "linux" && !mac.ready()) return null;
  const x = async (...a) => (await run("xdotool", a.map(String))).stdout.trim();
  // （刚起来的还没露出来：等一等；最小化了的搜不到，用上一次找到的）
  const last = mainWindow.last?.pid === pid ? mainWindow.last.win : null;
  let win = null;
  for (const end = Date.now() + 10_000; !win && Date.now() < end; win || (await new Promise((r) => setTimeout(r, 200))))
    win = (await x("search", "--onlyvisible", "--name", "SpaceKnife").catch(() => "")).split("\n").filter(Boolean).at(-1) ?? last;
  mainWindow.last = { pid, win };
  if (what === "size") await x("windowsize", win, ...more);
  // （容器里的 xdotool 不会最大化：拉到整个屏幕那么大）
  if (what === "max") await x("windowmove", win, 0, 0, "windowsize", win, ...(await x("getdisplaygeometry")).split(" "));
  if (what === "restore") await x("windowmap", win, "windowactivate", win);
  if (what === "min") await x("windowminimize", win);
  if (what === "away") {
    mainWindow.other ??= process.platform === "darwin" ? mac.other() : spawn("xev", ["-geometry", "80x80+0+0", "-name", "other"], { stdio: "ignore" });
    for (const end = Date.now() + 5000; Date.now() < end; ) {
      const other = await x("search", "--onlyvisible", "--name", "^other$").catch(() => "");
      if (other) { await x("windowactivate", other.split("\n")[0]); break; }
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  if (what === "back") await x("windowactivate", win, ...(more.length ? ["key", "--delay", 40, ...more] : []));
  if (what === "key") await x("key", "--delay", 40, ...more);
  const at = Object.fromEntries((await x("getwindowgeometry", "--shell", win)).split("\n").map((l) => l.split("=")));
  if (what === "click") await x("mousemove", +at.X + more[0], +at.Y + more[1], "click", 1);
  if (what === "clicked") await x("mousemove", +at.X + more[0], +at.Y + more[1], "click", 1);
  return { width: +at.WIDTH, height: +at.HEIGHT, focus: process.platform === "darwin" ? await x("infront") : "" };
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
