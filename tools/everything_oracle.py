"""Record what voidtools' Everything 1.4 returns for a list of searches (docs/filter-syntax-everything.md).

    uv run --no-project tools/everything_oracle.py <Everything.exe> <work folder> <out.json> [query ...]

A private copy of the program runs as its own instance, with its own settings and database in the
work folder, on a desktop that is never shown. It indexes only the fixture built there, installs
nothing, and answers over HTTP on 127.0.0.1. Without queries on the command line, the list below is
recorded; the replay is crates/sk-core/tests/filter_everything.rs.
"""

from __future__ import annotations

import ctypes
import datetime as dt
import json
import os
import shutil
import socket
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from ctypes import wintypes as w
from pathlib import Path

INSTANCE = "spaceknife-oracle"
KB, MB = 1024, 1024 * 1024

# attribute letters -> FILE_ATTRIBUTE_*
ATTRS = {"r": 0x1, "h": 0x2, "s": 0x4, "a": 0x20, "t": 0x100, "o": 0x1000, "i": 0x2000}

k32 = ctypes.WinDLL("kernel32", use_last_error=True)
u32 = ctypes.WinDLL("user32", use_last_error=True)
k32.CreateFileW.restype = w.HANDLE
k32.CreateFileW.argtypes = [w.LPCWSTR, w.DWORD, w.DWORD, w.LPVOID, w.DWORD, w.DWORD, w.HANDLE]
k32.DeviceIoControl.argtypes = [w.HANDLE, w.DWORD, w.LPVOID, w.DWORD, w.LPVOID, w.DWORD, w.LPVOID, w.LPVOID]
u32.CreateDesktopW.restype = w.HANDLE
u32.CreateDesktopW.argtypes = [w.LPCWSTR, w.LPCWSTR, w.LPVOID, w.DWORD, w.DWORD, w.LPVOID]


def fixture(now: dt.datetime) -> dict[str, dict]:
    """path (with `/`, folders end in one) -> size, mtime (local time), attribute letters."""
    old = dt.datetime(2020, 2, 3, 12, 0, 0)
    out: dict[str, dict] = {}

    def add(path: str, size: int = 3, at: dt.datetime = old, attrs: str = "a") -> None:
        out[path] = {"size": size, "at": at.isoformat(sep=" "), "attrs": attrs}

    for name in (
        "alpha.txt", "Alpha Beta.txt", "beta.TXT", "gamma", "foo bar.txt", "foobar.txt", "foo!bar.txt",
        "!bang.txt", "a;b.txt", "x&y.txt", "x'y.txt", ".gitignore", "archive.tar.gz", "noext",
        "café.txt", "cafe.txt", "CAFÉ2.txt", "cafe\u0301n.txt", "报告 2024.docx", "报告2023.docx",
        "foo-bar-baz.txt", "foo_bar_baz.txt", "foo1 bar.txt", "一foo二.txt", "foo.bar", "f(o)o.txt",
        "photos/beach.jpg", "photos/sub/deep.jpg", "Photos2/x.jpg", "proj/a.sln", "proj/src/main.rs",
        "many/f1", "many/f2", "many/f3", "many/s1/", "many/s2/", "empty1/", "onlysub/inner/", "foo.d/in.txt",
        "media/song.mp3", "media/clip.mp4", "media/pic.png", "media/tool.exe", "media/lib.dll", "media/pack.zip",
        "media/song", "a+b.txt", "mp3", "AND.txt", "or not.txt",
    ):
        add(name)
    for size in (0, 1, 1023, 1024, 1025, 1535, 1536, 1537, 2047, 2048, 2049, 10 * KB, 10 * KB + 1, 100 * KB, 100 * KB + 1,
                 MB - 1, MB, MB + 1, 2 * MB - 1, 2 * MB, 16 * MB, 16 * MB + 1, 128 * MB, 128 * MB + 1):
        add(f"size/s{size}.bin", size)
    for attrs in ("", "a", "r", "h", "s", "rh", "ahs", "t", "o", "i"):
        add(f"attr/at-{attrs or 'none'}.dat", attrs=attrs)
    add("attr/hiddendir/", attrs="h")
    add("attr/hiddendir/plain.dat", attrs="a")
    noon = now.replace(hour=12, minute=0, second=0, microsecond=0)
    for days in [*range(-16, 17), -30, -31, -45, -60, 40, 62]:
        d = noon + dt.timedelta(days=days)
        add(f"date/d{d:%Y%m%d}.log", at=d)
    for month in range(1, 13):
        add(f"date/m{now.year}{month:02}.log", at=dt.datetime(now.year, month, 15, 12))
        add(f"date/m{now.year - 1}{month:02}.log", at=dt.datetime(now.year - 1, month, 15, 12))
    for name, back in (("s30", 30), ("s90", 90), ("min10", 600), ("min50", 3000), ("h2", 7200), ("h20", 72000), ("h30", 108000)):
        add(f"date/ago-{name}.log", at=now.replace(microsecond=0) - dt.timedelta(seconds=back))
    for y in (2022, 2023, 2024, now.year + 1):
        add(f"date/y{y}first.log", at=dt.datetime(y, 1, 1, 0, 0, 0))
        add(f"date/y{y}last.log", at=dt.datetime(y, 12, 31, 23, 59, 59))
    for name, at in (("a", "2024-05-01 00:00:00"), ("b", "2024-05-01 10:30:00"), ("c", "2024-05-01 10:30:59"), ("d", "2024-05-01 10:31:00"),
                     ("e", "2024-05-01 23:59:59"), ("f", "2024-05-31 23:59:59"), ("g", "2024-06-01 00:00:00"), ("h", "2024-03-04 12:00:00"), ("i", "2024-04-03 12:00:00")):
        add(f"date/t{name}.log", at=dt.datetime.fromisoformat(at))
    return out


def build(root: Path, items: dict[str, dict]) -> None:
    if root.exists():
        subprocess.run(["attrib", "-r", "-h", "-s", str(root / "*"), "/s", "/d"], check=False)
        shutil.rmtree(root)
    root.mkdir(parents=True)
    for path, f in items.items():
        p = root / path
        if path.endswith("/"):
            p.mkdir(parents=True, exist_ok=True)
            continue
        p.parent.mkdir(parents=True, exist_ok=True)
        with p.open("wb") as h:
            if f["size"] > MB:  # sparse: nothing is written
                import msvcrt

                got = w.DWORD()
                k32.DeviceIoControl(msvcrt.get_osfhandle(h.fileno()), 0x900C4, None, 0, None, 0, ctypes.byref(got), None)
            h.truncate(f["size"])
    # folders last: their times change while files are made in them
    for path, f in sorted(items.items(), key=lambda kv: kv[0].count("/"), reverse=True):
        p = root / path
        t = int(dt.datetime.fromisoformat(f["at"]).timestamp())
        ns = (t * 10_000_000 + 116444736000000000) & 0xFFFFFFFFFFFFFFFF
        ft = w.FILETIME(ns & 0xFFFFFFFF, ns >> 32)
        h = k32.CreateFileW(str(p), 0x100, 7, None, 3, 0x02000000, None)
        if not k32.SetFileTime(w.HANDLE(h), ctypes.byref(ft), ctypes.byref(ft), ctypes.byref(ft)):
            raise ctypes.WinError(ctypes.get_last_error())
        k32.CloseHandle(w.HANDLE(h))
        k32.SetFileAttributesW(str(p), sum(ATTRS[c] for c in f["attrs"]) or 0x80)


class StartupInfo(ctypes.Structure):
    _fields_ = [
        ("cb", w.DWORD), ("lpReserved", w.LPWSTR), ("lpDesktop", w.LPWSTR), ("lpTitle", w.LPWSTR),
        ("dwX", w.DWORD), ("dwY", w.DWORD), ("dwXSize", w.DWORD), ("dwYSize", w.DWORD), ("dwXCountChars", w.DWORD),
        ("dwYCountChars", w.DWORD), ("dwFillAttribute", w.DWORD), ("dwFlags", w.DWORD), ("wShowWindow", w.WORD),
        ("cbReserved2", w.WORD), ("lpReserved2", w.LPVOID), ("hStdInput", w.HANDLE), ("hStdOutput", w.HANDLE), ("hStdError", w.HANDLE),
    ]


class ProcessInfo(ctypes.Structure):
    _fields_ = [("hProcess", w.HANDLE), ("hThread", w.HANDLE), ("pid", w.DWORD), ("tid", w.DWORD)]


def start(exe: Path, args: str, desktop: str) -> ProcessInfo:
    si, pi = StartupInfo(), ProcessInfo()
    si.cb = ctypes.sizeof(si)
    si.lpDesktop = desktop
    cmd = ctypes.create_unicode_buffer(f'"{exe}" {args}')
    if not k32.CreateProcessW(str(exe), cmd, None, None, False, 0, None, str(exe.parent), ctypes.byref(si), ctypes.byref(pi)):
        raise ctypes.WinError(ctypes.get_last_error())
    return pi


def settings(root: Path, port: int) -> str:
    keys = {
        "app_data": 0, "run_as_admin": 0, "check_for_updates_on_startup": 0, "show_tray_icon": 0,
        "auto_include_fixed_volumes": 0, "auto_include_removable_volumes": 0,
        "auto_include_fixed_refs_volumes": 0, "auto_include_removable_refs_volumes": 0,
        "allow_http_server": 1, "http_server_enabled": 1, "http_server_bindings": "127.0.0.1", "http_server_port": port,
        "http_server_allow_file_download": 0, "http_server_logging_enabled": 0,
        "index_size": 1, "index_date_modified": 1, "index_date_created": 1, "index_date_accessed": 1, "index_attributes": 1,
        "index_folder_size": 0,
        "folders": f'"{str(root).replace(chr(92), chr(92) * 2)}"', "folder_monitor_changes": 0,
    }
    return "[Everything]\n" + "".join(f"{k}={v}\n" for k, v in keys.items())


def ask(port: int, query: str, root: Path) -> list[str]:
    """The items of `root` a search finds: paths with `/`, folders end in one."""
    url = f"http://127.0.0.1:{port}/?" + urllib.parse.urlencode({"search": query, "json": 1, "path_column": 1, "count": 100000})
    with urllib.request.urlopen(url, timeout=30) as r:
        found = json.loads(r.read().decode("utf-8"))["results"]
    out = []
    for f in found:
        path = os.path.join(f["path"], f["name"]) if f["path"] else f["name"]
        if path.lower().startswith(str(root).lower() + "\\"):
            out.append(path[len(str(root)) + 1 :].replace("\\", "/") + ("/" if f["type"] == "folder" else ""))
        else:
            out.append("^" + path)  # the fixture's folder itself, or one above it
    return sorted(out)


# `{root}`: the fixture's folder
QUERIES = r"""
foo bar
foo bar|alpha
alpha|foo bar
<foo bar>|alpha
"foo bar"
foo" "bar
"foo*bar.txt"
"*.jpg"
*.jpg
foo*
f?o*
f?o
foo|
|foo
foo||alpha
| foo
foo |
! foo
!foo
!!foo
!<foo|size>
foo !bar
foo!bar
"!bang"
!bang
<foo
foo>
<foo <bar|baz>>
<foo bar|<alpha beta>>
< >
<>
foo:bar
size
size:
xyz:foo
a;b
quot:
x&y
xamp:y
xamp:y.txt
amp:
x#38:y
#33:bang
x#x26:y
foo#32:bar
&quot:
foo&sp:bar
x'y
xapos:y
f(o)o
a+b
AND
alpha AND beta
alpha OR gamma
NOT alpha
or
not
*
*.*
**
?
g*a
.gitignore
ext:gitignore
ext:gz
ext:tar.gz
ext:.jpg
ext:*.jpg
ext:jpg;png
ext:jpg|png
ext:
ext:jp?
ext:bar
ext:d
ext:"jpg"
!ext:jpg;png;bin;log;dat
photos
photos\
\photos
photos\beach
photos\*.jpg
*photos\*.jpg
**photos\*.jpg
*\photos\*
photos/beach
path:photos
path:photos beach
path:photos|alpha
path:*photos*
path:beach
nopath:photos\beach
path:tree\alpha
{root}\photos
{root}\photos\
"{root}\photos\"
file:foo
folder:foo
file: foo
folder: photos
file:photos
file:foo bar
folder:foo|alpha
file:<foo|photos>
!file:
!folder:
!folder:foo
!file:foo
files:foo
folders:foo
nofiles:foo
nofolders:foo
file:folder:foo
case:foo
case:Alpha
case: Alpha
case:<Alpha|photos>
case:Alpha|photos
nocase:ALPHA
case:nocase:ALPHA
regex:^foo
regex:^foo$
regex:^foo.txt$
regex:foo bar
regex:"foo bar"
regex:foo|alpha
regex:"foo|alpha"
<regex:foo>
regex:^(foo|alpha)
regex:(?=foo)foo
regex:a(b
regex:^[a-c]
regex:photos\\beach
path:regex:photos\\beach
regex:path:photos\\beach
regex: foo
regex:foo bar baz
regex:FOO
case:regex:FOO
wfn:foo.bar
exact:foo.bar
wholefilename:foo
wfn:foo*
startwith:foo
endwith:txt
endwith:.jpg
startwith:fo*
ww:foo
wholeword:foo
ww:bar
ww:2024
ww:"foo bar"
nowildcards:foo*
nowildcards:*
wildcards:foo*
diacritics:cafe
nodiacritics:cafe
cafe
café
CAFÉ
ascii:foo
utf8:foo
size:1024
size:=1024
size:1kb
size:1k
size:1KB
size:=1kb
size:>1kb
size:>=1kb
size:<1kb
size:<=1kb
size:!1kb
size:!=1kb
size:1.5kb
size:1mb
size:1m
size:1kib
size:1kb..2kb
size:1kb-2kb
size:1024..2048
size:..1kb
size:1kb..
size:>1kb..2kb
size:1kb;2kb
size:empty
size:tiny
size:small
size:medium
size:large
size:huge
size:gigantic
size:unknown
size:>tiny
size:0
size:abc
size:-1
size:>1000
!size:>1kb
folder:size:>0
folder:size:0
len:5
len:>14
len:4..5
root:
parent:{root}\many
parent:{root}\many\
parent:many
parent:"{root}\many"
infolder:{root}\photos
nosubfolders:{root}\photos
!parent:{root}\size
empty:
!empty:
child:*.sln
child:sln
child:main.rs
child:beach
child:s1
child:foo|alpha
childcount:5
childcount:0
childcount:>4
childfilecount:3
childfoldercount:2
childfoldercount:>0
attrib:h
attrib:rh
attrib:hr
attrib:H
attributes:s
attrib:d
attrib:n
attrib:a
attrib:i
attrib:t
attrib:o
attrib:p
attrib:hd
attrib:z
attrib:
attrib:h;s
!attrib:a
attr:h
count:3
dupe:
type:text
dm:today
dm:yesterday
dm:tomorrow
dm:thisweek
dm:lastweek
dm:pastweek
dm:prevweek
dm:currentweek
dm:nextweek
dm:comingweek
dm:thismonth
dm:lastmonth
dm:pastmonth
dm:nextmonth
dm:thisyear
dm:lastyear
dm:nextyear
dm:last1week
dm:last2weeks
dm:last7days
dm:last1day
dm:last2days
dm:last24hours
dm:last10mins
dm:last15minutes
dm:last100seconds
dm:last1month
dm:last2months
dm:last1year
dm:next2days
dm:next1week
dm:past3days
dm:last3hours
dm:monday
dm:tuesday
dm:wednesday
dm:sunday
dm:fri
dm:january
dm:december
dm:dec
dm:may
dm:2024
dm:2024-05
dm:2024-05-01
dm:2024-05-01T10:30
dm:2024-05-01T10:30:59
dm:2024-05-01T10
dm:20240501
dm:202405
dm:2024/5/1
dm:2024/05
dm:05/2024
dm:5/2024
dm:03/04/2024
dm:2024-5-1
dm:=2024
dm:>2024
dm:>=2024
dm:<2024
dm:<=2023
dm:2022..2023
dm:2023..2024-05
dm:2024-05-01..2024-05-31
dm:2023-2024
dm:..2022
dm:2027..
dm:>today
dm:<today
dm:>=today
dm:<=today
dm:>lastweek
dm:<lastweek
dm:<last2weeks
dm:>last2days
dm:lastweek..today
dm:unknown
dm:2024-13
dm:abc
dm:2days
dm:<2days
dm:>2days
dm:1week
dm:
dm:2024;2023
dm:!2024
dm:"today"
dc:2024
da:2024-05
datemodified:2024
date-modified:2024
folder:dm:today
!dm:>2000
""".strip("\n").split("\n")


def main() -> int:
    exe, work, out = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
    queries = sys.argv[4:] or QUERIES
    if queries == ["-"]:
        queries = [line for line in sys.stdin.read().split("\n") if line]
    root = work / "tree"
    now = dt.datetime.now()
    items = fixture(now)
    build(root, items)
    run = work / "app"
    shutil.rmtree(run, ignore_errors=True)
    run.mkdir(parents=True)
    shutil.copy2(exe, run / "Everything.exe")
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    ini = run / "Everything.ini"
    ini.write_text(settings(root, port), encoding="utf-8")
    name = "SpaceKnifeOracle"
    desktop = u32.CreateDesktopW(name, None, None, 0, 0x10000000, None)
    if not desktop:
        raise ctypes.WinError(ctypes.get_last_error())
    opts = f'-instance {INSTANCE} -config "{ini}" -db "{run / "oracle.db"}"'
    pi = start(run / "Everything.exe", opts + " -startup", name)
    try:
        for _ in range(100):
            time.sleep(0.2)
            try:
                if len(ask(port, "", root)) >= len(items):
                    break
            except OSError:
                pass
        else:
            raise SystemExit("Everything did not index the fixture")
        answers = {q: ask(port, q.replace("{root}", str(root)), root) for q in queries}
    finally:
        start(run / "Everything.exe", f"-instance {INSTANCE} -exit", name)
        if k32.WaitForSingleObject(pi.hProcess, 10_000):
            k32.TerminateProcess(pi.hProcess, 1)  # ours: the handle this script opened
    out.write_text(json.dumps({"program": "Everything 1.4.1", "now": now.isoformat(sep=" ", timespec="seconds"), "root": str(root), "items": items, "answers": answers},
                              ensure_ascii=False, indent=None, separators=(",", ":")).replace("},\"", "},\n\"").replace("],\"", "],\n\"") + "\n", encoding="utf-8", newline="\n")
    print(f"{len(items)} items, {len(answers)} searches -> {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
