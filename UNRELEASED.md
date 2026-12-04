# Unreleased changes · 未发布的更新

**English** · [简体中文](#简体中文)

What is already done for the next version, **0.3.7**, and not in a release yet. When that version is published, this list becomes its release notes and the file starts over.

### What's new

(nothing yet)

### Fixes

- **What you delete leaves the map at once.** After deleting from the basket, the deleted items could stay in the map until the drive was scanned again, mostly on a system drive, where files keep changing: SpaceKnife waited for a quiet moment that never came. The folders that held them are now read again right after the deletion, and changes too many to follow one by one are caught up within 10 seconds even when the drive is never quiet. Refreshing a folder (F5) is no longer kept waiting either.
- **SpaceKnife closes by itself when the installer or another program asks it to (Windows).** Installing a new version while SpaceKnife was open, the installer's request to close it went unanswered, and SpaceKnife was ended 5 seconds later instead of closing. This version's installer also closes a running 0.3.5 or 0.3.6 properly. Closing the window yourself (its close button, Alt+F4, the taskbar) always worked.

---

## 简体中文

下一版 **0.3.7** 已经做完、但还没发布的更改。这一版发布时，这里的内容会成为它的发布说明，然后这个文件清空，重新开始记录。

### 新功能

（暂无）

### 修复

- **删掉的东西立刻从图上消失。** 从删除篮删除之后，删掉的项可能一直留在图上，直到重新扫描这块盘；系统盘上最常见，因为那里总有文件在变，SpaceKnife 要等一个一直等不到的安静时刻。现在删除之后马上重新读放过它们的文件夹；文件变化多到没法逐条跟上时，盘一直不安静也最晚 10 秒内补上。刷新一个文件夹（F5）也不会再被拖住。
- **安装程序或别的程序请求关闭时，SpaceKnife 会自己关闭（Windows）。** 以前开着 SpaceKnife 安装新版本时，安装程序的关闭请求得不到回应，SpaceKnife 要等 5 秒后被强制结束，而不是自己关掉。这一版的安装程序也能正常关闭正在运行的 0.3.5 或 0.3.6。自己关窗口（关闭按钮、Alt+F4、任务栏）一直都正常。
