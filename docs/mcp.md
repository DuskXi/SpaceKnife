# AI 助手（MCP）

SpaceKnife 通过 [MCP](https://modelcontextprotocol.io)（Model Context Protocol）把扫描结果交给 AI 助手：Claude Desktop、Claude Code、Cursor、VS Code 等支持 MCP 的客户端可以让 AI 扫描文件夹和磁盘、查看哪里占了空间、用过滤语法查找、找出 SpaceKnife 认得出能清理的文件夹（缓存、临时文件、构建产物……，附带说明和清理方式）。**通过 MCP 删除不了任何东西**：最多是在应用内把项放进删除篮，看不看、删不删由用户在应用里决定。

实现在 `crates/sk-server/src/mcp/`（工具层 `mod.rs`，应用内服务器 `http.rs`）和 `crates/sk-server/src/cli/mcp.rs`。协议本身（版本协商、两种传输、会话）用官方 Rust SDK（`rmcp`）。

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

只有应用的后端才开应用内服务器（`Tuning::mcp_server`）：`spaceknife-cli mcp` 自己的后端和测试里的后端读的也是这份设置，但不会去抢这个端口。

## 2. 工具

所有大小都是磁盘占用（allocated），另给逻辑大小；路径是绝对路径，按系统写法。每个结果都是结构化 JSON（`structuredContent`），同时放一份文本。

| 工具 | 作用 | 用到的协议方法 |
|---|---|---|
| `list_drives` | 本机的盘和卷：容量、已用、可用、文件系统、介质、是否系统盘 / 可移动 / 网络 | `volume.list` |
| `scan` | 扫描文件夹或盘（只读），默认等到扫完（最多 300 s，可设 0–3600），没扫完就返回进度。`method` 默认 `hard`；`auto` 在 Windows 上读整盘 NTFS 的 $MFT，可能请求管理员权限 | `scan.start`、`scan.status` |
| `scan_status`、`list_scans` | 扫描的状态和总量；打开着的扫描（应用内：包括用户打开的） | `scan.status`、`scan.list` |
| `describe` | 一个路径：大小、文件和文件夹数、最大的文件、按类别的空间、最大的子项、它是什么、能不能清理、怎么清理 | `tree.find`、`tree.summary`、`tree.children`、洞察规则 |
| `list_children` | 文件夹的子项，按大小或名称，分页 | `tree.children` |
| `find` | 用过滤语法（[filter-syntax.md](filter-syntax.md)）查找，按大小 / 名称 / 数目排序，可限定在某个路径下；一个文件夹里大量小的匹配合成一行 | 临时视图上的 `view.filter`、`view.results` |
| `cleanup_candidates` | 洞察规则（[insights.md](insights.md)）认得出、不是「保留」的文件夹，从大到小，带说明、清理方式和命令（只显示，不执行）；命中的文件夹不再往下看 | 洞察规则 |
| `list_snapshots`、`open_snapshot` | 保存的快照；把一个快照当作扫描打开 | `snapshot.list`、`snapshot.load` |
| `close_scan` | 关闭这个助手打开的扫描（应用内不能关用户打开的） | `scan.close` |
| `stage_for_deletion`（仅应用内） | 把文件或文件夹放进删除篮；受保护的项照常被拒绝并给出原因。不删除任何东西 | `tree.find`、`basket.add` |
| `deletion_basket`（仅应用内） | 删除篮现在有什么、删掉能腾出多少 | `basket.list` |

工具通过本进程内的一个会话（`Session::internal`）调用后端自己的协议方法：参数校验、保护规则、并发限制都和界面的请求一样。这个会话收不到事件和视图帧（直接丢弃）；`find` 用完就关掉它开的视图。工具执行失败（路径不在扫描里、过滤式写错）返回 `isError: true` 和原因；未知工具、参数类型不对是协议错误（-32602）。工具都标了注解：只读的 `readOnlyHint`，全部 `destructiveHint: false`。

不提供执行删除、清空删除篮、改设置的工具。

## 3. 协议

- 版本：2026-07-28（无握手：每个请求带 `_meta` 里的协议版本和客户端能力，`server/discover`），以及 2025-11-25、2025-06-18、2025-03-26、2024-11-05（`initialize` 握手）。由 SDK 协商。
- stdio：一行一条 JSON-RPC 消息；stdout 上只有协议（日志写 stderr，默认 WARN，`--log-level` 可改）；stdin 关闭即退出。
- Streamable HTTP：旧版本的客户端有会话（`Mcp-Session-Id`），2026-07-28 的请求无状态。`Host` 只接受本机回环地址（防 DNS 重绑定），带 `Origin` 的请求只接受本机来源（网页里的脚本来不了），没有令牌或令牌不对返回 401。服务器只监听 127.0.0.1。

## 4. 设置与协议方法

- `advanced.mcp_enabled`（开关，默认关）、`advanced.mcp_port`（1024–65535，默认 47330）：改了立即生效（`handlers::settings::apply_live`）。端口被占用时不开，原因显示在设置页。
- `mcp.status`：开没开、在不在监听、地址、错误、旁边的 `spaceknife-cli` 路径。
- `mcp.token`：令牌（没有就生成）；`regenerate: true` 换一个新的，用旧令牌的助手随即被拒。只给应用自己的界面：MCP 内部会话调用时拒绝。

## 5. 测试

`crates/sk-server/tests/mcp.rs`：作为子进程的 `spaceknife-cli mcp`（旧版握手与无状态两种、扫描一个文件夹后的各个工具、stdout 上只有协议、stdin 关闭后退出）；应用内服务器（设置打开前不监听、令牌、外来的 Origin、看得到用户的扫描、放进删除篮但文件还在、不能关用户的扫描、换令牌、关掉后端口释放）；不是应用的后端不开服务器。界面：`McpConnect.test.ts`。
