# Unreleased changes · 未发布的更新

**English** · [简体中文](#简体中文)

What is already done for the next version, **0.3.8**, and not in a release yet. When that version is published, this list becomes its release notes and the file starts over.

### What's new

- **AI assistants can compare two folders.** The new MCP tool `compare_folders` matches two folders item by item, by their path inside each, for example a copy and its original or a backup: what is only on one side (a whole folder counts once, with its files), the files whose size differs (or also their modified time), and how many are the same. It looks at names, sizes and times only, never at the files' contents.

### Fixes

- **Chinese in paths and numbers no longer falls back to a serif font (mostly on Windows).** Paths, sizes and the other monospaced text showed their Chinese characters in SimSun; they now use the bundled Noto Sans SC, like the rest of the interface ([#31](https://github.com/DuskXi/SpaceKnife/issues/31)).
- **Disks: no more garbled model and serial number for some NVMe drives (Windows).** When a drive's driver answered the identify request with the wrong page, its binary fields were shown as text; SpaceKnife now checks the answer and otherwise keeps the names Windows reports ([#33](https://github.com/DuskXi/SpaceKnife/issues/33)).

---

## 简体中文

下一版 **0.3.8** 已经做完、但还没发布的更改。这一版发布时，这里的内容会成为它的发布说明，然后这个文件清空，重新开始记录。

### 新功能

- **AI 助手可以比较两个文件夹。** 新的 MCP 工具 `compare_folders` 把两个文件夹按各自下面的相对路径逐项比，比如一份拷贝和它的原件、一个备份：只在一边的项（整个文件夹只在一边时算一项，带上它的文件数）、大小不同（也可以比修改时间）的文件、相同的有多少。只看名称、大小和时间，不读文件内容。

### 修复

- **路径和数字里的中文不再落到宋体（主要在 Windows 上）。** 路径、大小等等宽文字里的中文以前显示成系统的宋体，现在和界面其他地方一样用内置的 Noto Sans SC（[#31](https://github.com/DuskXi/SpaceKnife/issues/31)）。
- **「本机磁盘」里部分 NVMe 盘的型号和序列号不再是乱码（Windows）。** 有的驱动对识别请求返回了另一种数据，里面的二进制内容被当成文字显示；现在先核对，不对就保留 Windows 报告的名称（[#33](https://github.com/DuskXi/SpaceKnife/issues/33)）。
