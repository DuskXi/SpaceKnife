# Unreleased changes · 未发布的更新

**English** · [简体中文](#简体中文)

What is already done for the next version, **0.3.7**, and not in a release yet. When that version is published, this list becomes its release notes and the file starts over.

### What's new

- **AI assistants (MCP).** Assistants that speak MCP (Claude, Cursor, VS Code and others) can now work with SpaceKnife: scan a drive or folder, see where the space went, search with the filter syntax, and list the folders SpaceKnife knows can be cleaned up (caches, temporary files, build output), with what each is and how to clean it. Two ways in: the assistant starts `spaceknife-cli mcp` itself, or connects to SpaceKnife while it runs (Settings › Advanced › AI assistants (MCP), off by default; this computer only, with a token the settings page copies), where it also sees the scans you have open and can put items into the Delete basket for you. Nothing can be deleted through MCP: what goes into the basket waits for you in the app.

### Fixes

- **What you delete leaves the map at once.** After deleting from the basket, the deleted items could stay in the map until the drive was scanned again, mostly on a system drive, where files keep changing: SpaceKnife waited for a quiet moment that never came. The folders that held them are now read again right after the deletion, and changes too many to follow one by one are read again after 10 seconds even when the drive is never quiet (less often while it stays that busy). Rescan current view (F5) is no longer kept waiting either.
- **Fewer wrong cleanup hints.** The `node_modules` folders of installed programs (Node.js versions installed with nvm, apps built on Electron) are no longer called safe to delete, and the shader caches of graphics drivers (NVIDIA, AMD, Intel, DirectX) are now recognised as safe to clean.
- **SpaceKnife closes by itself when the installer or another program asks it to (Windows).** Installing a new version while SpaceKnife was open, the installer's request to close it went unanswered, and SpaceKnife was ended 5 seconds later instead of closing. This version's installer also closes a running 0.3.5 or 0.3.6 properly. Closing the window yourself (its close button, Alt+F4, the taskbar) always worked.

---

## 简体中文

下一版 **0.3.7** 已经做完、但还没发布的更改。这一版发布时，这里的内容会成为它的发布说明，然后这个文件清空，重新开始记录。

### 新功能

- **AI 助手（MCP）。** 支持 MCP 的 AI 助手（Claude、Cursor、VS Code 等）现在可以使用 SpaceKnife：扫描盘或文件夹、查看空间去了哪里、用过滤语法查找、列出 SpaceKnife 认得出能清理的文件夹（缓存、临时文件、构建产物），附上它是什么、怎么清理。两种接入方式：助手自己启动 `spaceknife-cli mcp`；或者连到正在运行的 SpaceKnife（「设置 › 高级 › AI 助手（MCP）」，默认关；只在本机，要带令牌，设置页可以复制），这时它还能看到你打开的扫描，并替你把项放进删除篮。通过 MCP 删除不了任何东西：放进删除篮的项在应用里等你处理。

### 修复

- **删掉的东西立刻从图上消失。** 从删除篮删除之后，删掉的项可能一直留在图上，直到重新扫描这块盘；系统盘上最常见，因为那里总有文件在变，SpaceKnife 要等一个一直等不到的安静时刻。现在删除之后马上重新读放过它们的文件夹；文件变化多到没法逐条跟上时，盘一直不安静也在 10 秒后照样重新读（一直这样忙时间隔逐渐拉长）。「重新扫描当前视图」（F5）也不会再被拖住。
- **清理提示更准了。** 已安装程序自带的 `node_modules`（nvm 装的 Node.js 版本、基于 Electron 的应用）不再被说成可以安全删除；显卡驱动的着色器缓存（NVIDIA、AMD、Intel、DirectX）现在认得出来，标为可以放心清理。
- **安装程序或别的程序请求关闭时，SpaceKnife 会自己关闭（Windows）。** 以前开着 SpaceKnife 安装新版本时，安装程序的关闭请求得不到回应，SpaceKnife 要等 5 秒后被强制结束，而不是自己关掉。这一版的安装程序也能正常关闭正在运行的 0.3.5 或 0.3.6。自己关窗口（关闭按钮、Alt+F4、任务栏）一直都正常。
