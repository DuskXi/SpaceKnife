# Unreleased changes · 未发布的更新

**English** · [简体中文](#简体中文)

What is already done for the next version, **0.3.8**, and not in a release yet. When that version is published, this list becomes its release notes and the file starts over.

### What's new

- **Filter with the search syntax of Everything.** The funnel at the left of the filter box switches between two syntaxes: the SpaceSniffer style as before, and one compatible with Everything, where a space means "and", `|` means "or", and a word finds every name that contains it.
  - `report ext:pdf|ext:docx size:>1mb dm:lastyear`, `C:\Users\lenny\Downloads\ !ext:zip`, `regex:"^IMG_\d+"`, `empty:`, and the usual functions, modifiers and date words. What SpaceKnife doesn't record (file contents, duplicates, media details) is an error, never ignored silently.
  - A word that matches a folder counts everything in it: `node_modules` shows how much all of them take. `folder:node_modules size:>1gb` finds the large ones, `file:` looks at a file's own name only.
  - Every view keeps its own syntax, and switching brings back what you wrote in the other one. New views start with your last choice (Settings › General › Filter syntax); at first that is the SpaceSniffer style, whose filters work as before.
  - Also in the command palette, on the command line (`run … search "…"`), and for AI assistants (`find` with `syntax`).
- **AI assistants can compare two folders.** The new MCP tool `compare_folders` matches two folders item by item, by their path inside each, for example a copy and its original or a backup: what is only on one side (a whole folder counts once, with its files), the files whose size differs (or also their modified time), and how many are the same. It looks at names, sizes and times only, never at the files' contents.
- **Hide a folder right from the picture** ([#26](https://github.com/DuskXi/SpaceKnife/issues/26)). Right-click a folder's block, bar or sector and choose **Hide this folder from the picture**: it goes on the list in Settings › Visualization › Hidden folders and leaves the picture at once, with no path to type. For a folder on the list the item reads **Stop hiding this folder** (it is drawn while Hide folders is off, or while you are zoomed into it). The command palette has both for the selected folder. They aren't offered for the scan's root, the MFT quick scan's `$NTFS metadata` and `$Orphaned files`, or in snapshot comparisons: the item is grayed out and says why. If a folder you put in the delete basket has hidden folders in it, the basket says that they are deleted too.

- **A comparison recognizes what only moved.** A folder you moved or a file you renamed used to be a decrease in one place and growth in another. It is now a **Moved** entry of its own, with where it was and where it is, and no longer part of the growth and decrease totals. The net change stays the same.
  - A folder that moved as a whole is one entry, however many files are in it. What was changed in it after the move still counts as growth or decrease.
  - On the map both ends are purple with fine stripes. The hover card says where to or where from, and right-clicking a block leads to its other end. **Changes shown** has a new option, **Moved**, and the side panel a list of the moves.
  - SpaceKnife goes by the file system's own file numbers, and by name, size and modified time where there are none. When it isn't sure, the item stays deleted and new. Moves to another drive are not recognized yet.
  - `compare_folders`, for AI assistants and plugins, lists the moves as well.
- **What isn't on this computer is marked, everywhere.** Network drives, cloud drives such as Google Drive or rclone, and folders that OneDrive, iCloud, Dropbox or another service keeps in sync now have an icon, a text and a color of their own.
  - On the start page they come after your own drives, under **Not on this computer**. Tabs, the status bar, the picture, the hover card and the details panel say what you are looking at, and **Disks** adds them up separately.
  - Files that are only online are counted on their own ("5 files are online, 134 GB takes no space here"), and the filter `:attr:cloud` finds them. Scans still never make a cloud service download anything.
  - Drives and online-only folders a scan doesn't go into are listed in the details panel; click one to scan it.
  - The Delete basket says when deleting an item also deletes it online and on your other devices, or on a server, and mentions OneDrive's **Free up space** for when you only want the space here. It doesn't stop you or ask twice.
  - AI assistants and the JSON export get the same facts.
- **File classes go deeper, and the colors with them.** Three small squares follow **Classes** in the toolbar: coarse is the classes as before, medium their groups (source code, build output, virtual disks…), fine the languages and formats (Rust, Python, MP4…). Click one or press `Shift+C`: no block moves, only the colors change.
  - The colors in one class are shades of the same family, about a dozen in a picture. A color once given stays for the rest of the scan.
  - **Choose how the classes are colored.** Settings › Appearance › **Class colors**: several colors per class; one color per class, only lighter and darker, which stays calm with many levels; or that with Programs in teal, further from the green of Data. Each choice has a sample next to it.
  - The legend of **Classes** can be clicked: look at one class alone, with clearly different colors in it and everything else gray.
  - The **Classes** page of the details panel opens to groups and languages. Filters know them too: `:class:code/rust`.
  - Files in a project count as what they are: weights as data, pictures as pictures; build output, downloaded packages and version control as code. Settings › File classes changes that.
- **Point at a row, see it in the picture.** Rest the pointer on a class, a color in the legend, one of the largest files, a tag, a search result, a change in a comparison or an item in the delete basket, and its blocks are striped while the rest dims. Where only part of a block is it, that much of the block is striped. In the command palette a filter shows what it would leave before you press Enter. The other way round, pointing at a block marks its row in the list. The filter and the selection stay as they are; Settings › Appearance › **Light up what you point at in a list** switches it off.
- **Known places are marked.** Folders such as a Steam library, Docker's data or a Git repository have a short bar in front of their name and say what they are, and the parts of a path that belong to one are bracketed. Only the largest few in a picture are marked, and several of a kind side by side share one mark. Settings › Appearance › **Mark style** changes the bar to a light along the edge, or to the words alone. One that is only named like that has no mark and says "Named like …". It only says what a folder is, not that it can be deleted. Settings › Appearance › Point out known places turns it off.
- **See what is mostly in a folder.** The hover card and the details panel have a bar and a line such as "Looks like: Model training (4 of them)", and the details say why. The **Classes** page can sort **By purpose** instead: how much goes to models and training, photos, code and projects, and where the largest places are. All of it is worked out from names, extensions and sizes; no file is read.
- **Scanning several drives at once is much faster on Windows.** As soon as you picked more than one place, SpaceKnife listed every folder of all of them, even of drives it could have read in seconds. Now each one is read the fastest way there is for it, all at the same time: whole NTFS drives with the MFT quick scan, the rest folder by folder. Two drives with 14 million items together took 13 seconds instead of 27 on the test computer.
  - **Scan details**, the status bar and the log say how each place was read and how long it took. If the quick scan doesn't work for one drive, only that one is listed instead, and you see why.
  - The disk load limit now applies to each physical disk on its own. It used to follow the first one only.

### Fixes

- **Cleanup notes don't vouch for anything any more.** 34 of the built-in notes (what a folder is and how to clean it) said that deleting was "safe". SpaceKnife goes by a folder's name and place and can't promise that, so they now say what is lost, how it usually comes back and what has to be downloaded again.
- **`node_modules` and Python environments that belong to a program are no longer called ready to delete.** SpaceKnife goes by a folder's name and place, and took the ones that portable programs, game tools and ready-made packages carry for a project's; without them such a program stops working. Where the place shows that they are a program's own, they aren't suggested any more; everywhere else the note asks you to make sure first that the folder is in a project of your own. The same goes for the output of front-end frameworks (`.next`, `.nuxt` …) and for a folder named `NVIDIA` or `AMD` in a drive's root. On Windows, the JetBrains Toolbox app no longer counts as a cache.
- **An AI assistant (MCP) no longer gets the wrong one of two nearly equal names.** When it named a file whose name ends in a space, and one of the same name without the space lay next to it, SpaceKnife took that one, for the Delete basket too; a path is now taken exactly as it is given.
- **Folder masks with an extension find folders.** `\*.app` or `\*.photoslibrary` in the filter box matched nothing, because a mask that ends in an extension only looked at files.
- **Chinese in paths and numbers no longer falls back to a serif font (mostly on Windows).** Paths, sizes and the other monospaced text showed their Chinese characters in SimSun; they now use the bundled Noto Sans SC, like the rest of the interface ([#31](https://github.com/DuskXi/SpaceKnife/issues/31)).
- **Disks: no more garbled model and serial number for some NVMe drives (Windows).** When a drive's driver answered the identify request with the wrong page, its binary fields were shown as text; SpaceKnife now checks the answer and otherwise keeps the names Windows reports ([#33](https://github.com/DuskXi/SpaceKnife/issues/33)).
- **Hard links count once in every scan.**
  - Windows: a scan that lists every folder counted a file once for each of its hard links, so `C:\Windows` or a uv or pnpm cache looked larger than it is and the total could exceed the drive's used space. On NTFS and ReFS drives it now counts each file once, like the MFT scan; Btrfs drives still count every link.
  - Windows, Linux and macOS: live monitoring added a new hard link as if it were a new file, and deleting the name that counted took the file's size away although other names were left. Both are right now, without a rescan.
  - Every scan counts such a file at the path that sorts first, so two scans of the same drive no longer put its size in different folders. Compared with a snapshot from an earlier version, folders full of hard links can therefore show a change once.
- **Live monitoring follows files that grow or shrink on ReFS drives and network shares (Windows).** There, a file that was already in the map kept its old size when it was written to, until something in its folder was added, deleted or renamed, or until a rescan. Its new size now shows up by itself, as on NTFS drives.
- **The number of items stays right while live monitoring runs.** The count in the status bar grew with every change in a folder, although no items were added, and could stay too high for a long time.
- **Two folders with the same path in an MFT scan.** SpaceKnife's own folders for NTFS metadata and orphaned files could have the same name as a real item in the drive's root; they now get a number, such as "(2)" ([#2](https://github.com/DuskXi/SpaceKnife/issues/2)).
- **Your own insight rules are used.** Rule files in the `insights` folder of the settings folder (what a folder is and whether it can be cleaned up) were documented but never read; they are now, when the app starts.
- **Tags without a display name no longer show "true"** in Settings › Tags. The names themselves were not affected.
- **A scan that was stopped while it was paused can be continued.** It stayed at "Scanning" and never moved again; resuming it before stopping was the way around it.
- **Badges in a comparison no longer cover names and sizes.** In the flame graph, the polar flame graph and on low blocks, **New**, **Deleted** and the others lay on the words. They now go beside them, and where there is no room for the word there is a small mark.
- **Delete works after a click in a list.** Click one of the largest files, a place under **By purpose** or a change in a comparison, press Delete, and it goes into the delete basket. Nothing happened before, because the row kept the key to itself.
- **The details panel follows what you select.** Now and then it stayed with the item selected before, although the picture already showed the new one, until something else changed. When the window asked twice in the same moment, SpaceKnife could take the newer question for the older one and drop it. The same could keep an older filter, or what an earlier row had lit in the picture.
- **"1 item", not "1 items"**, everywhere in the English interface and the command line ([#1](https://github.com/DuskXi/SpaceKnife/issues/1)).
- **Many tabs no longer push the settings button out of a small window.** At the smallest window size, from the fourth tab on, the whole window's contents grew wider than the window, and the buttons at the top right, the end of the toolbar and part of the picture were out of reach. Tabs now get narrower instead, and the button for a new tab always stays in sight.
- **The window can be closed while a dialog is open.** The dimmed background of dialogs and of the command palette lay over the minimize, maximize and close buttons too: the first click only closed the dialog, and with some of them nothing happened at all. The three buttons now always work.
- **The window no longer opens to "Lost connection to the backend" on some Windows computers.** The interface talks to the rest of SpaceKnife over a port of this computer that Windows picks. If Windows was set to pick from low numbers too (some network tools do that), it could be one of the few that browser engines refuse to connect to, such as 6666 or 10080, and SpaceKnife couldn't be used until it was started again. It now takes another one. With Windows' own settings this never happened. If you choose the port yourself in headless mode, it stays yours, and SpaceKnife tells you when browsers won't open it.
- **No more blank picture without a word.** The pictures are drawn by the graphics card. Where SpaceKnife can't use one, as on Linux in a virtual machine without 3D acceleration, there was only an empty area. It now says there that the picture can't be drawn, why, and what you can do, and has a button to try again. The same when the graphics driver stops and doesn't come back. The largest files, filters, the command palette and the Delete basket work without the picture.

---

## 简体中文

下一版 **0.3.8** 已经做完、但还没发布的更改。这一版发布时，这里的内容会成为它的发布说明，然后这个文件清空，重新开始记录。

### 新功能

- **过滤可以用 Everything 的搜索语法写。** 点过滤框左边的漏斗图标，在两种语法之间切换：原来的 SpaceSniffer 式，和兼容 Everything 的写法：空格是「并且」，`|` 是「或者」，写一个词就是「名字里包含它」。
  - `report ext:pdf|ext:docx size:>1mb dm:lastyear`、`C:\Users\lenny\Downloads\ !ext:zip`、`regex:"^IMG_\d+"`、`empty:`，以及常用的函数、修饰和日期的词。SpaceKnife 没有记录的（文件内容、重复文件、媒体信息）会报错，不会悄悄忽略。
  - 一个词匹配到文件夹时，里面的内容整个算上：输入 `node_modules` 就知道它们一共占多少。`folder:node_modules size:>1gb` 找出其中大的，`file:` 只看文件自己的名字。
  - 每个视图各记各的语法，切换时换回你在那种语法里写过的内容。新视图用你最后一次的选择（设置「常规 › 过滤框的语法」）；一开始仍是 SpaceSniffer 式，原来的过滤照常能用。
  - 命令面板、命令行（`run … search "…"`）和 AI 助手（`find` 的 `syntax`）也能用。
- **AI 助手可以比较两个文件夹。** 新的 MCP 工具 `compare_folders` 把两个文件夹按各自下面的相对路径逐项比，比如一份拷贝和它的原件、一个备份：只在一边的项（整个文件夹只在一边时算一项，带上它的文件数）、大小不同（也可以比修改时间）的文件、相同的有多少。只看名称、大小和时间，不读文件内容。
- **在画面里直接隐藏文件夹**（[#26](https://github.com/DuskXi/SpaceKnife/issues/26)）。右键单击文件夹的块、条或扇区，选「在画面中隐藏这个文件夹」：它加进「设置 › 可视化 › 隐藏的文件夹」，立即离开画面，不用再输入路径。已经在列表里的文件夹，这一项是「不再隐藏这个文件夹」（「隐藏文件夹」关着时，或放大在它里面时，画面里能看到它）。命令面板对选中的文件夹也有这两条命令。扫描的根、MFT 快速扫描的 `$NTFS 元数据` 和 `$孤立文件`、快照对比里不能用：这一项是灰色的，并说明原因。放进删除篮的文件夹里有隐藏掉的文件夹时，篮里会写明它们也一起删。

- **对比认得出只是搬了地方的东西。** 搬走一个文件夹、给文件改个名，以前在对比里是一处减少、另一处增长。现在单独算作「移动」，写明原来在哪、现在在哪，不再算进增长和减少的合计；净变化不变。
  - 整个文件夹搬走只算一处，不管里面有多少文件。搬走以后又改过的部分，照样算增长或减少。
  - 图上两头都是带细斜纹的紫红色。悬停卡写明搬到了哪里、从哪里搬来，右键能跳到另一头。「显示的变化」多了一项「移动」，侧栏多了移动的列表。
  - 靠文件系统自己的文件编号来认，没有编号时看名称、大小和修改时间。拿不准的仍算删除和新增。搬到另一块盘上的还认不出来。
  - AI 助手和插件用的 `compare_folders` 也会列出移动的项。
- **不在这台电脑上的东西，处处都标出来。** 网络盘、云盘（Google Drive、rclone 等），以及由 OneDrive、iCloud、Dropbox 等服务同步的文件夹，现在各有图标、文字和颜色。
  - 启动页上它们排在本机的盘后面，自成一组「不在这台电脑上」。标签、状态栏、画面、悬停卡和详情面板都写明你看的是什么，「本机磁盘」里单独合计。
  - 只在云端的文件单独数出来（「5 个文件在云端，134 GB 不占本机空间」），过滤 `:attr:cloud` 能找到它们。扫描照旧不会让云盘程序下载任何东西。
  - 扫描没有进去的盘和只在云端的文件夹，列在详情面板里，点一处就能单独扫描。
  - 删除篮会说明哪些项删了以后云端和其他设备上也会删掉、哪些删的是服务器上的文件；只想腾出本机空间时，提示可以用 OneDrive 的「释放空间」。不拦，也不多问一次。
  - AI 助手和 JSON 导出也带上这些信息。
- **类别可以分得更细，颜色跟着分。** 工具栏的「类别」后面多了三个小方块：粗是原来的大类，中分到组（源代码、编译产物、虚拟磁盘……），细到语言和格式（Rust、Python、MP4……）。点一下或按 `Shift+C` 就换，方块不动，只换颜色。
  - 同一大类的几种颜色是一个色系，一幅图大约十来种。一次扫描里给过的颜色一直不变。
  - **类别怎么上色可以选。** 「设置 › 外观 › 类别的配色」：一类多色；一类一色，只分深浅，层数开得多也不乱；或者再把程序挪到青，离数据的绿远一点。每种旁边都有样子。
  - 「类别」的图例现在能点：点一个大类就只看它，里面的按不同颜色分开，别的变灰。
  - 详情面板的「类别」页能展开到组和语言。过滤也认：`:class:代码/Rust`。
  - 项目里的文件按文件本身算：权重归数据，图片归图片；编译出来的、下载的依赖包和版本库归代码。设置「文件类别」里可以换。
- **指着一行，图上就亮。** 鼠标停在一个类别、图例里的一种颜色、一个最大文件、一种标签、一条匹配结果、对比里的一项变化或删除篮里的一项上，它在图上的块就盖上条纹，其余变暗。一块里只有一部分是它时，占多少铺多少。在命令面板里写过滤式，不用按回车就看得到会剩下哪些。反过来，指着图上的一块，列表里代表它的那一行会标出来。过滤和选中都不变；不想要就关掉「设置 › 外观 › 在图上亮出指着的那一行」。
- **认得的地方标出来了。** Steam 游戏库、Docker 的数据、Git 仓库这类文件夹，名字前面有一根短竖条，写着它是什么；路径里属于它的几段也括起来。一幅图里只标最大的几处，挨在一起的同类只标一次。「外观 › 标记的样子」里可以换成边上的一道光，或者只写名字。只是名字像的不标，写「像是…」。它只说明这是什么，不表示可以删。设置「外观 › 标出认得的地方」可以关掉。
- **文件夹里主要是什么，一眼看得到。** 悬停卡和详情面板多了一条占比和一句话，比如「看起来是模型训练，有 4 个」，详情里写着凭什么。「类别」页可以换成「按用途」：模型和训练、照片和图片、代码和项目各占多少，最大的几处在哪。都按名字、扩展名和大小推断，不读文件内容。
- **Windows 上一次扫几个盘快多了。** 以前只要选了不止一个位置，就全部逐个文件夹地列，连几秒就能读完的盘也一样。现在每个位置各用最快的办法，同时进行：整个 NTFS 盘用 MFT 快速扫描，其余的逐个文件夹列出。在测试用的电脑上，两个盘共 1400 万项从 27 秒降到 13 秒。
  - 「扫描详情」、状态栏和日志写明每个位置用的是哪种、花了多久。某个盘用不了快速扫描时，只有它改用硬扫描，并写明原因。
  - 磁盘负载上限现在对每块物理磁盘分别起作用，以前只看第一块。

### 修复

- **清理说明不再替你担保。** 内置的说明（这个文件夹是什么、怎样清理）里有 34 条写着「删除是安全的」。SpaceKnife 是按名字和位置认的，保证不了这一点，所以现在只写会丢什么、一般怎么找回来、要不要重新下载。
- **程序自带的 `node_modules` 和 Python 环境不再被说成可以直接删除。** SpaceKnife 是按名字和位置认的，便携程序、游戏工具、整合包自带的也被当成了项目里的，删了那个程序就用不了。现在位置上看得出是程序自带的，不再列进清理建议；其余的，说明里会请你先确认它在自己的项目里。前端框架的构建输出（`.next`、`.nuxt` 等）和盘根目录里叫 `NVIDIA`、`AMD` 的文件夹也一样。Windows 上，JetBrains Toolbox 程序本身不再被算进缓存。
- **AI 助手（MCP）不会再把名字几乎一样的两项认错。** 助手用路径指一个名字末尾有空格的文件，旁边又有不带空格的同名文件时，以前认成了后者，放进删除篮的也是它；现在按原样认。
- **带扩展名的文件夹掩码找得到文件夹了。** 过滤框里的 `\*.app`、`\*.photoslibrary` 以前什么都匹配不到，因为以扩展名结尾的掩码只看了文件。
- **路径和数字里的中文不再落到宋体（主要在 Windows 上）。** 路径、大小等等宽文字里的中文以前显示成系统的宋体，现在和界面其他地方一样用内置的 Noto Sans SC（[#31](https://github.com/DuskXi/SpaceKnife/issues/31)）。
- **「本机磁盘」里部分 NVMe 盘的型号和序列号不再是乱码（Windows）。** 有的驱动对识别请求返回了另一种数据，里面的二进制内容被当成文字显示；现在先核对，不对就保留 Windows 报告的名称（[#33](https://github.com/DuskXi/SpaceKnife/issues/33)）。
- **硬链接在哪种扫描里都只算一次。**
  - Windows：逐个文件夹的硬扫描以前按每个硬链接各算一次，`C:\Windows`、uv 或 pnpm 的缓存看着比实际大，合计还可能超过盘的已用空间。现在 NTFS 和 ReFS 盘上每个文件只算一次，和 MFT 扫描一样；Btrfs 盘上仍然每个链接都算。
  - Windows、Linux 和 macOS：实时监控把新建的硬链接当成新文件加进去；删掉计入大小的那个名字时，明明还有别的名字，大小却没了。现在都对，也不用重扫。
  - 所有扫描都把大小算在路径排在最前的那个名字上，同一个盘扫两次，大小不会再落在不同的文件夹里。因此和以前版本的快照对比时，硬链接多的文件夹可能会显示一次变化。
- **ReFS 盘和网络共享上，文件变大变小，实时监控跟得上了（Windows）。** 以前在这两种地方，图里已有的文件被改写后仍显示旧的大小，要等同一个文件夹里有新增、删除、改名，或者重新扫描才会更新。现在和 NTFS 盘一样自动更新。
- **实时监控开着时，项数不再虚高。** 文件夹里每有变化，状态栏的「N 项」就跟着变大，哪怕没有多出东西，而且可能很久都降不回来。
- **MFT 扫描里不再有两个路径相同的文件夹。** SpaceKnife 自己加的「NTFS 元数据」「孤立文件」文件夹可能和盘根目录里真有的项同名，现在重名时会加上「(2)」这样的编号（[#2](https://github.com/DuskXi/SpaceKnife/issues/2)）。
- **自己写的洞察规则起作用了。** 设置文件夹里 `insights` 下的规则文件（说明某个文件夹是什么、能不能清理），文档里写了，程序却一直没有读；现在启动时会读。
- **没有起显示名的标签不再显示成「true」**（设置 › 标签）。标签本身没有受影响。
- **暂停着停下的扫描可以继续了。** 以前会一直停在「正在扫描」不动，要先恢复再停止才没事。
- **对比里的小标签不再压住名字和大小。** 火焰图、火焰-极坐标图和比较矮的块里，「新增」「已删除」这些标签以前盖在字上，现在放在旁边；放不下字时换成小记号。
- **在列表里点一行，再按 Delete 就管用了。** 最大的文件、「按用途」里的一处、对比里的一条变化，点中再按 Delete，就放进删除篮。以前没有反应，因为这个键被那一行自己留下了。
- **详情面板总是跟着选中的走。** 以前偶尔会停在上一次选中的那一项，图上已经是新的了，要等别的地方变一下才换过来。原因是界面在同一刻问了两次，SpaceKnife 有时把新的当成旧的丢掉了。过滤和「指着一行，图上就亮」也可能因此停在前一次。
- **英文界面和命令行里不再出现「1 items」**，数目是 1 时用单数（[#1](https://github.com/DuskXi/SpaceKnife/issues/1)）。
- **标签多了，不再把设置按钮挤出窗口。** 窗口缩到最小时，开到第 4 个标签，整个窗口的内容就比窗口宽，右上角的按钮、工具栏右端和一部分图都到了外面，点不到。现在改成标签变窄，「新建标签」一直看得见。
- **对话框开着时也能关窗口。** 对话框和命令面板变暗的背景把右上角的最小化、最大化、关闭也盖住了：点第一下只关掉对话框，有的怎么点都没反应。现在这三个按钮一直管用。
- **个别 Windows 电脑上，窗口打开后不再一直是「后端连接中断」。** 界面通过本机的一个端口和 SpaceKnife 的其他部分通信，端口由 Windows 挑。如果 Windows 被设成从很小的号码挑起（有的网络工具会这样改），就可能挑到 6666、10080 这类浏览器内核不肯连的端口，这一次就用不了，要重新启动才行。现在会换一个。Windows 自己的默认设置下碰不到这个问题。无头模式里你自己指定的端口不会被换掉，浏览器连不上时会提示你。
- **画不出图时会说明原因，不再是一片空白。** 图是用显卡画的。程序用不上显卡时，比如 Linux 虚拟机没有打开 3D 加速，图的位置以前只有一片空白。现在那里写着画不出来、为什么、可以怎么办，还能点「再试一次」。显卡驱动中途停了又没有恢复的，也一样。没有图，最大的文件、过滤、命令面板和删除篮都照常能用。
