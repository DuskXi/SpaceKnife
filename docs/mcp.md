# AI 助手（MCP）

SpaceKnife 通过 [MCP](https://modelcontextprotocol.io)（Model Context Protocol）把扫描结果交给 AI 助手：Claude Desktop、Claude Code、Cursor、VS Code 等支持 MCP 的客户端可以让 AI 扫描文件夹和磁盘、查看哪里占了空间、用过滤语法查找、找出 SpaceKnife 认得出能清理的文件夹（缓存、临时文件、构建产物……，附带说明和清理方式）。**通过 MCP 删除不了任何东西**：最多是在应用内把项放进删除篮，看不看、删不删由用户在应用里决定。

工具本身在 `crates/sk-server/src/tools/`，不依赖 MCP（将来的插件用同一份，见 [plugins.md](plugins.md)）；MCP 这一层在 `crates/sk-server/src/mcp/`（协议 `mod.rs`，应用内服务器 `http.rs`）和 `crates/sk-server/src/cli/mcp.rs`。协议本身（版本协商、两种传输、会话）用官方 Rust SDK（`rmcp`）。

## 1. 两种接入方式

| | `spaceknife-cli mcp` | 应用内的 MCP 服务器 |
|---|---|---|
| 谁启动 | AI 助手按配置启动这个程序 | 正在运行的 SpaceKnife（「设置 › 高级 › AI 助手（MCP）」，默认关） |
| 传输 | stdio（stdin / stdout 上是协议，日志在 stderr） | Streamable HTTP，`http://127.0.0.1:<端口>/mcp`（默认端口 47330） |
| 后端 | 自己的一个后端（与 `spaceknife-cli scan` 一样：同一套扫描、设置、快照、洞察规则），助手关掉 stdin 时退出 | 应用自己的后端：用户已经打开的扫描都在 |
| 工具 | 见第 2 节 | 第 2 节的全部，加上删除篮的两个 |
| 鉴权 | 不需要（只有启动它的助手能和它说话） | `Authorization: Bearer <令牌>`；令牌在配置目录的 `mcp.json`（只有本用户能读），设置页复制、可更换 |

`spaceknife-cli` 装在应用旁边（各种安装方式都有）。设置页的「AI 助手连接」两种都给出可以直接粘贴的配置：

```json
{ "mcpServers": { "spaceknife": { "command": "C:\\Program Files\\SpaceKnife\\spaceknife-cli.exe", "args": ["mcp"] } } }
```

```json
{ "mcpServers": { "spaceknife": { "type": "http", "url": "http://127.0.0.1:47330/mcp", "headers": { "Authorization": "Bearer <令牌>" } } } }
```

大多数客户端认这种 `mcpServers` 写法；VS Code 的 `mcp.json` 顶层叫 `servers`，Claude Desktop 的配置文件只认 stdio（`command`）那种。

`spaceknife-cli mcp` 在便携版里和应用、无头模式一样用程序旁边的 `data`（`cli::headless::prepare_home`）。AppImage 里的 `spaceknife-cli` 在挂载点里，应用一关就没了；macOS 上从下载位置直接打开的应用被系统挪到临时位置运行（App Translocation）：这两种情况 `mcp.status` 不给路径，设置页说明先解包或先移进「应用程序」。

只有应用的后端才开应用内服务器（`Tuning::mcp_server`：桌面应用和 `spaceknife-cli serve` / `headless` 这些带界面的后端）：`spaceknife-cli mcp` 自己的后端和测试里的后端读的也是这份设置，但不会去抢这个端口。

## 2. 工具

所有大小都是磁盘占用（allocated），另给逻辑大小；路径是绝对路径，按系统写法。每个结果都是结构化 JSON（`structuredContent`），同时放一份文本。

| 工具 | 作用 | 用到的协议方法 |
|---|---|---|
| `list_drives` | 本机的盘和卷：容量、已用、可用、文件系统、介质、是否系统盘 / 可移动 / 网络；`location` 用一句话说明不是本机的盘在哪里（局域网的服务器、云盘……），本机的盘为 null | `volume.list` |
| `scan` | 扫描文件夹或盘（只读），默认等 45 s（很多客户端一个请求只等 60 s；可设 0–3600），没扫完就返回进度、扫描 id 和提示。同一组路径已经在扫时（助手等不及、又调了一次）直接用那个扫描。`method` 默认 `auto`：已经有管理员权限（或提权助手还在）时读整盘 NTFS 的 $MFT（快得多），从不为助手弹出授权，没有权限时照常逐个文件夹列出（`hard`；明确要了 `auto` 才附一句说明）。一个文件有几处硬链接也只算一次（docs/native.md 2.2）；只有 Windows 上逐个文件夹扫描 Btrfs 盘时认不出来，算几次，结果里的 `hard_links` 说明这一点。结果的 `items` 是文件数加文件夹数（后端的 `items` 是节点表的行数，实时监控追加新行、整理之前不减）。不自动保存快照（助手反复扫描会把用户自己同一文件夹的快照挤掉）。网络路径（`\\server\share`）不扫：Windows 会用用户的账号去登录那台电脑 | `scan.list`、`scan.start`、`scan.status` |
| `scan_status`、`list_scans` | 扫描的状态和总量；打开着的扫描（应用内：包括用户打开的） | `scan.status`、`scan.list` |
| `describe` | 一个路径：大小、文件和文件夹数、最大的文件、按类别的空间（`by_class`：SpaceKnife 的文件类别，认得出的文件夹，如程序、游戏、代码仓库，里面的文件随它的类别）、最大的十几种语言和格式（`by_kind`，编号如 `code/rust`，见 [class-tree-and-places.md](class-tree-and-places.md) 附一）、路径里认得的地方（`known_places`：规则的编号、哪一类、认得还是只有名字像、到哪个文件夹为止；不给名字）、最大的子项（没有子文件夹时不列，和最大的文件相同）、它是什么、能不能清理、怎么清理。不只在这台电脑上的带 `location`（见下），里面没有进去扫描的地方列在 `not_scanned`。对文件只给它自己和它的类别。多根扫描不给路径时报错并列出各个根。文件夹带 `contents`：按里面的文件看起来是什么（[composition.md](composition.md)），只有固定的词和数字；规则认得的以规则（`about`）为先，它也不是能不能删的依据 | `tree.find`、`tree.summary`、`tree.children`、洞察规则 |
| `list_children` | 文件夹的子项，按大小或名称，分页；多根扫描不给路径时列出各个根。前 60 个文件夹各带简短的 `contents` | `tree.children` |
| `find` | 用过滤语法查找文件：`syntax` 是 `skf`（[filter-syntax.md](filter-syntax.md)，不写时）或 `everything`（[filter-syntax-everything.md](filter-syntax-everything.md)；整个匹配的文件夹是一条结果，`kind` 为 `folder`，另给 `matching_folders`），按大小、名称或修改时间排序、分页，可限定在某个路径下，并给出全部匹配的文件数和大小。过滤式在一个临时视图上应用（用户的文件类别、标签照样算），结果直接从视图的过滤结果里沿「子树里有匹配」的节点收集：不经过画面，画不出来的深处的文件也一个不漏 | 临时视图上的 `view.filter`，`FilterResult` |
| `cleanup_candidates` | 洞察规则（[insights.md](insights.md)）认得出、不是「保留」的文件夹，从大到小，带说明、清理方式和命令（只显示，不执行）；命中的文件夹不再往下看，`rule` 是规则的编号。只有扩展包认得的（`from_extension_pack`、`extension_pack_id`）不带说明，里面有内置规则认得的就只列里面的。不给路径时看整个扫描（多根扫描的每个根）。可以按清理方式（`safe` / `tool` / `review`）筛选、分页（默认 15 条），给出全部候选的个数和大小；说明来自扩展包的带 `from_extension_pack`（扩展包的名字），它的说明在 `about` 里单独一条；每种候选的长说明只在 `about` 里出现一次（同一段说明挂在每个 `node_modules`、`target` 下面，答复会大到客户端放不下）。简短的 `contents` 说里面实际是什么，不影响谁是候选、怎么清理 | 洞察规则 |
| `sort_by_purpose` | 一个文件夹（或整个扫描）的空间按用途分成几类：模型和训练、照片、代码、游戏、缓存……，大文件夹拆开，散在各处的同类合在一起；每个字节只在一类里，每个地方带着凭什么归进来的（[composition.md](composition.md) 第 4 节） | 直接读扫描（与 `tree.purposes` 相同） |
| `compare_folders` | 两个文件夹（两次扫描，或一次扫描里的两个位置）按各自下面的相对路径逐项比：只在一边的项（整个文件夹只在一边时算一项，带上它的文件数和大小）、大小不同的文件（`check: size_and_time` 时还比修改时间，相差 2 秒以内算相同：FAT 的时间精度是 2 秒）、相同的有多少；比的是逻辑大小（不同的盘上占用会因簇大小、压缩而不同）；名字在 Windows 上不分大小写；读不了（或还没读到）的文件夹单独列出。每类按大小列出前 `limit` 项，个数和大小总是全部的。只看名称、大小和时间，不读文件内容。另一边换了路径还在的（移动、改名）在 `moved` 里（见下）。扫描还在进行时拒绝 | 两棵树的节点表（`diff_folders`），`diff/moves.rs` |
| `survey`（0.3.8） | 一次问完跨很多文件夹的问题：先给几类文件夹或文件起名字（按名字、里面或旁边有什么、大小、时间、类别），再要结果表（每个成员一行，带它属于谁、里面有多少；或者按类别、扩展名、年月、所属分组）。用来代替一个文件夹一个文件夹地 `describe`。写法、上限和分批见 [plugins.md](plugins.md) 5.9 | 节点表（`sk-core/src/survey.rs`） |
| `list_snapshots`、`open_snapshot` | 保存的快照；把一个快照当作扫描打开。只打开 `list_snapshots` 列出的（别处的文件可能是谁都能伪造的名称和大小，网络路径还会让 Windows 去登录） | `snapshot.list`、`snapshot.load` |
| `close_scan` | 关闭这个助手打开的扫描（应用内不能关用户打开的） | `scan.close` |
| `stage_for_deletion`（仅应用内） | 把文件或文件夹放进删除篮；受保护的项照常被拒绝并给出原因。不删除任何东西。不只在这台电脑上的项带 `location`。节点号随读到它们时树的编号（`generation`）一起交给删除篮：期间树重新编号了就被拒绝，重新查一次 | `tree.find`、`basket.add` |
| `deletion_basket`（仅应用内） | 删除篮现在有什么、删掉能腾出多少 | `basket.list` |

**`location`**（`tools/place.rs`，规则见 [places.md](places.md)）：`describe`、`cleanup_candidates`、`stage_for_deletion`、`deletion_basket` 的结果里，一项不只在这台电脑上时才有：`drive`、`drive_is`（在哪台服务器或哪家云盘上）、`synced_by`（由谁同步）、`holds_synced_folder_of`（里面有谁的整个同步文件夹）、`only_online`（内容在云端的文件数和字节数）、`not_scanned`（没有进去扫描的原因），以及 `if_deleted`：删掉它在别处会怎样，助手应当转告用户。都是事实，不含账户名。

**`compare_folders` 的 `moved`**（0.3.8；规则见 [manage.md](manage.md) 3.1）：只在左边和只在右边的东西里，哪些其实是同一个，只是换了路径。只加字段，原来的字段和数字一个不变：移动的仍然算在 `only_left` 和 `only_right` 里（原处又新建了同名文件的，在 `different` 里），另外说明其中有多少是移动的。参数 `moves: "off"` 不找。

```json
"moved": {
  "count": 2, "files": 41,
  "from": {"size": 930000, "size_text": "908 KB", "size_on_disk": 934000},
  "to":   {"size": 935000, "size_text": "913 KB", "size_on_disk": 939000},
  "items": [
    {"from": {"path": "Downloads\\project", "size": 30000, "size_text": "29.3 KB", "size_on_disk": 32768},
     "to":   {"path": "Code\\project",      "size": 35000, "size_text": "34.2 KB", "size_on_disk": 36864},
     "kind": "folder", "renamed": false, "files": 40, "by": "file_id",
     "left_files": 41, "matched_percent": 97, "changed_files": 1, "grown": 5000}
  ],
  "more": 1
},
"only_left": {"count": 3, "size": 967000, "size_on_disk": 970752,
              "moved": {"count": 1, "files": 41, "size": 930000, "size_on_disk": 934000},
              "items": [{"path": "Downloads\\project", "moved_to": {"path": "Code\\project"},
                         "moved": {"files": 40, "size": 30000, "size_on_disk": 32768}}]},
"different": {"count": 1, "moved": {"left_files": 1, "right_files": 0}}
```

- 每一处移动都写两头：`from`（左边）和 `to`（右边）的相对路径，以及**搬走的那部分**在两头各有多大，逻辑大小和占用都有。`kind`：`file`、`folder`（整个文件夹），或 `files`（一个文件夹里的若干文件到了另一个文件夹，路径是这两个文件夹；`.` 是比较的文件夹自己）。`by`：`file_id` 按文件编号，`name_size_time` 按名称、大小和修改时间。文件夹另有原来的文件数 `left_files` 和认出是同一个的百分比 `matched_percent`；搬走以后又改过的有 `changed_files` 和 `grown`（逻辑大小的增减）。
- `moved` 顶层的 `count`、`files`、`from`、`to` 是**全部**的合计，不只是列出的；`items` 从大到小列前 `limit` 处，没列出的有几处在 `more` 里。
- `only_left.moved` / `only_right.moved`：这一边的合计里有多少是移动的。`count` 是整条都搬走（搬来）、没剩下别的的条数，所以真正消失的是 `only_left.count − only_left.moved.count` 条、`size_on_disk` 也同样相减，真正新出现的同理。列出的条目自己也带 `moved`（里面有多少是移动的），整条就是一处移动的另有 `moved_to` / `moved_from`。
- **把移动的从各文件夹的变化里拿掉，总和仍然对**：每个文件最多在一处移动里，占用的口径和 `list_children`、`describe` 的 `size_on_disk` 一样。对一处移动，从 `from.path` 这一项和它的每一层上级的变化里加回 `from.size_on_disk`，从 `to.path` 这一项和它的每一层上级里减去 `to.size_on_disk`（`kind` 是 `files` 时，路径那个文件夹自己也算在内）。这样每个文件夹剩下的就是没有移动的那些东西的变化，两头共同的上级一加一减；整个比较范围剩下的变化再加上所有移动自己的 `to − from`，正好是原来的总变化。只拿掉列出的那些也守恒，没列出的留在原来的「消失」「新出现」里。
- 两边不是同一块盘（备份和原件）时，编号对不上，只按名称、大小和时间找。搬到第三个地方的不找。

每次工具调用在本进程内的一个自己的会话（`Session::internal`）里调用后端自己的协议方法：参数校验、保护规则、并发限制都和界面的请求一样；后端「后来的请求优先」按会话算，同时进行的调用（同一个助手并行调用，或应用里的几个助手）不会互相取消。这个会话收不到事件和视图帧（直接丢弃），调用结束时（出错、panic 也一样）关掉它开的视图。工具执行失败（路径不在扫描里、过滤式写错、参数用不了）返回 `isError: true` 和原因（后端给的细节也带上），模型能据此改正；只有未知工具是协议错误（-32602）。没有参数的工具忽略多给的参数（有的客户端每次都加一个）。工具都标了注解：只读的 `readOnlyHint`，全部 `destructiveHint: false`。

不提供执行删除、清空删除篮、改设置的工具。

## 3. 协议

- 版本：2026-07-28（无握手：每个请求带 `_meta` 里的协议版本和客户端能力，`server/discover`），以及 2025-11-25、2025-06-18、2025-03-26、2024-11-05（`initialize` 握手）。由 SDK 协商。
- stdio：一行一条 JSON-RPC 消息；stdout 上只有协议（日志写 stderr，默认 WARN，`--log-level` 可改）；stdin 关闭即退出。
- Streamable HTTP：旧版本的客户端有会话（`Mcp-Session-Id`），2026-07-28 的请求无状态。`Host` 只接受本机回环地址（防 DNS 重绑定），带 `Origin` 的请求只接受本机来源（网页里的脚本来不了），没有令牌或令牌不对返回 401（在 Host、Origin 的检查之前；外站的 Host、Origin 是 403，格式不对的 Host 是 400）。服务器只监听 127.0.0.1，连接数和请求头的时间和应用的另一个服务器一样有上限（`http::Limits`：32 个连接，请求头 20 s；一个请求最长等到 `scan` 的最长等待）。同一台电脑的其他用户可以在服务器关着时先占这个端口，读到连过来的助手带的令牌：端口被占时设置页会说明。

## 4. 设置与协议方法

- `advanced.mcp_enabled`（开关，默认关）、`advanced.mcp_port`（1024–65535，默认 47330）：改了立即生效（`handlers::settings::apply_live`）。端口被占用时不开，原因显示在设置页。
- `mcp.status`：开没开、在不在监听、地址、错误、旁边的 `spaceknife-cli` 路径。
- `mcp.token`：令牌（没有就生成）；`regenerate: true` 换一个新的，用旧令牌的助手随即被拒。只给应用自己的界面：MCP 内部会话调用时拒绝。

## 5. 测试

`crates/sk-server/tests/mcp.rs`：作为子进程的 `spaceknife-cli mcp`（旧版握手与无状态两种、扫描一个文件夹后的各个工具、stdout 上只有协议、stdin 关闭后退出；深处的匹配、对文件的 `describe`、多根扫描、用不了的参数是工具错误、多给的参数、不存快照、别处的「快照」、网络路径）；应用内服务器（不是应用的后端不开、设置打开前不监听、令牌、外来的 Origin、看得到用户的扫描、放进删除篮但文件还在、不能关用户的扫描、换令牌、关掉后端口释放；同一个测试里按顺序做，因为这些服务器共用一份设置文件）。界面：`McpConnect.test.ts`。
