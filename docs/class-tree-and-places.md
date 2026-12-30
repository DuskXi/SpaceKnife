# 类别分级和路径识别库

两份取值表拿真实的整盘扫描试过（第 5 节），表本身在文末。写到哪一步见第 6 节。

它和[看成分](composition.md)是一件事的三层：

1. **类别树**：一个文件是什么（到语言、到格式）。
2. **路径识别库**：一条路径里哪几段是一个认得的东西。
3. **看成分**：认不得的文件夹，按里面的文件说像什么。它现在自带的扩展名表和标志表并进上面两层，只留下判断。

三层都只说「是什么」，不说安全，更不说能不能删。

## 1. 定下来的事

### 1.1 项目文件夹里的权重、数据集算不算代码

用**丙**（用户 2026-12-28 定）。三种都留在设置里。

| | 做法 | 结果 |
|---|---|---|
| 甲 | 项目文件夹里的一切都算代码（现在这样） | 「代码」里大半是权重、数据和图片，看不出代码有多少 |
| 乙 | 按文件本身算，只有没有类别的才跟项目走 | 权重归数据，图片归图片；但 `target` 里的 `.dll` 归了「程序」，`node_modules` 里的 `.json` 归了「数据」 |
| **丙（默认）** | 同乙，另外**生成的和下载的整个归代码**，单独成组：编译产物、依赖包、版本库、开发缓存 | 「数据」里是真的数据，「程序」里是真的程序，手写的代码和生成的东西分得开 |

设置项是 `classes.projects`：`all`（甲）、`files`（乙）、`files_and_output`（丙）。换了马上生效，不用重新扫描。

### 1.2 以前算「其他」、其实认得的，收进来

有 123 个扩展名 0.3.8 以前算「其他」，现在都收进各自的大类，表里标着**收进来**，每个只归一处。大头是源代码：着色器（`.glsl`、`.hlsl`、`.shader`）、网页（`.html`）、汇编、Fortran、Zig 等，收进「代码」；还有一些归别的大类，比如 `.xisf` 归「数据」、`.fsb` 归「音频」。

大类的编号和意思都不变，但「其他」会变小，别的大类会变大一点。用户自己改过的类别表不受影响。

### 1.3 不挪的

`.sh`、`.ps1`、`.bat` 现在算「程序/系统」，`.sql` 算「数据/模型」，`.log` 算「程序/系统」。它们照旧，只是在那个大类下面单独成一级。挪动会让用户已经写好的过滤变了结果。

## 2. 类别树

### 2.1 规矩

- 三级：**粗**（现在的 10 类）、**中**（36 个，每个大类最多 5 个）、**细**（131 个，到语言和格式）。
- 每个文件只属于**一个**细级，细级只有一个上级。所以每一级加起来都等于上一级，粗细来回切，总数对得上。
- 大类的编号、名字、意思不变。
- 取值只增加，不改名，不改意思。

### 2.2 一个文件怎么定到细级

1. **先定大类**，办法和现在一样：用户给文件夹指定的类别、认得的文件夹（游戏、模型缓存、系统）、扩展名，加上第 1.1 节选的项目规则。
2. **再在这个大类下面定细级**：
   - 大类是「代码」，而且在认得的生成文件夹、依赖文件夹、版本库、工具缓存里（由路径识别库说）：归那一组，不看扩展名。
   - 大类是「游戏」：按文件本来的大类归到资源包、程序、视频、图片、声音。
   - 其他：按扩展名查表。几种东西共用的扩展名看下一节。
3. 查不到的，归这个大类里说得出的最细一级：分不出语言的归 `other-code`，不认得的扩展名归 `other/unknown`。

### 2.3 一个扩展名几种语言

看**同一个文件夹**里别的文件；这个文件夹里没有线索，再看隔壁的（上一级文件夹下面的几个文件夹，比如 `include` 旁边的 `src`）。在项目里再往上看几级（`include/lib` 和 `src`）；直接放在盘根下的几个文件夹互相没有关系，不算隔壁。还定不了就不猜。

| 扩展名 | 看旁边有什么 | 定不了时 |
|---|---|---|
| `.h` | `.cpp` `.cc` `.cxx` `.hpp` → C++；`.c` → C；`.mm` `.xib`，或者 `.m` → Objective-C。都有时算 C++ | 「C/C++ 头文件（分不出）」 |
| `.m` | `.mm` `.xib` `.storyboard` → Objective-C；`.mlx` `.mat` `.slx` → MATLAB；都没有、有 `.h` → Objective-C | 其他代码 |
| `.ts` `.mts` | 先看大小像不像录像（和现在一样），不像的是 TypeScript；旁边只有 `.qm` 的是 Qt 的翻译 | |
| `.pl` | `.pm` `.t` `.pod` → Perl；`.plt` → Prolog | 其他代码 |
| `.fs` | `.fsproj` `.fsi` `.fsx` → F#；`.vs` `.vert` `.frag` → 着色器 | 其他代码 |
| `.v` | `.sv` `.vh` → Verilog；`v.mod` → V | 其他代码 |
| `.obj` | `.mtl` `.fbx` `.stl` → 三维模型（留在「其他」）；否则是编译出来的目标文件 | |
| `.cl` | `.lisp` `.asd` → Lisp；否则旁边有别的着色器或 C 代码 → OpenCL | 其他代码 |

只看名字，不读内容。以后按内容识别合进来，读过的文件以内容为准。

### 2.4 用户改过的类别

一句话：**大类听用户的，下面几级按文件本身的格式跟过去。**

- **自己加的类是大类**，和内置的 10 个平级。它下面自动有中级和细级：里面的扩展名在表里原来属于哪个细级，就在这个类下面出现同名的一级。比如把 `.blend` 和 `.psd` 放进自己的「工作文件」类，下面就有「三维模型和图纸」和「Photoshop」。表里没有的扩展名归「其余」。
- **把一个扩展名从一个大类挪到另一个**：它的细级一起过去。`.log` 挪到「文档」，「文档」下面就多一个「日志」，「程序/系统」下面少一个。
- **给文件夹指定类别**：里面的文件都归那个大类。本来就是这一类的照常分；别的归到「按文件夹归进来的」，下面按各自本来的大类分（图片、视频、数据……）。
- 第一版不让用户改中级和细级本身，也不让自己加细级：先看有没有人要。

### 2.5 编号和存储

- 每项存一个字节：最细一级的编号。上面几级查一张小表得到，所以**切换粗细不重新扫描，也不重新算整棵树**。
- 编号不是固定的，由「内置的表加用户的表」生成，程序里和协议里都用文字编号（`code/rust`），那个字节只在内部和画面数据里用。
- 一个字节放得下 255 个。内置的用 131 个，其余给用户的类用。万一不够，从最小的用户类开始把细级并成中级，再不够并成「其余」。每一级加起来仍然相等，只是分得粗一点。
- 内存不增加：文件夹归类现在每项占 4 个字节，其中 3 个只对少数文件夹有意义，改成只记那些文件夹。
- 和现在一样，跟着扫描增量更新：新列出的文件夹算新的，旁边的文件变了，只重算那个文件夹。

### 2.6 滑块怎样做到随时切

- 画面数据的每一行带三级各一个编号，和它占这一行的百分之几。文件是 100；折叠的文件夹、「N 个小项」给占得最多的那一类，隐藏的文件夹和关掉的回收站不算在内。拖动滑块不用问后端。
- **三级各算各的**：占得最多的细级不一定在占得最多的中级里。滑块停在哪一级，就看哪一级的那一对。
- 小到没有名字的块也有。没有东西的（可用空间、空文件夹）是 255。
- 汇总直接给三级各自的文件数和字节数。

### 2.7 过滤的写法

`:class:` 后面写大类，斜杠后面写中级或细级：

| 写法 | 意思 |
|---|---|
| `:class:代码` | 整个大类，和现在一样 |
| `:class:代码/源代码`、`:class:code/source` | 一个中级 |
| `:class:代码/Rust`、`:class:code/rust` | 一个细级 |
| `:class:code/source/rust` | 也认，写全了 |
| `\|:class:code/build` | 取反 |

- **规范写法**是编号，省掉中级：`:class:code/rust`。同一个大类里，中级和细级的编号不重复，所以省掉也不含糊（测试检查）。
- **能写也能读回来**：先认编号，再认名字。现有的名字里本来就有斜杠（`数据/模型`、`Video/Movies`、`Audio/Music`），所以整个名字先当大类找，找不到再从后往前拆。表里的名字已经核对过，没有一个拆开以后和现有的名字或别名撞上。用户给自己的类起名时，不许起成已有的「大类/下级」。
- 大类和它的下级同时写（几个类别条件是「或」），化简成大类。中级同理。
- 例外照旧：`.3gp` 同时在视频和音频里，`:class:音频` 仍然匹配它；但在树里它只属于视频，`音频/…` 不匹配。
- Everything 语法里写法一样（`class:code/rust`），两种语法来回换时意思不丢。

### 2.8 和「里面是什么」对不对得上

看成分（[composition.md](composition.md)）说的是文件自己是什么，类别树还要看它放在哪里。同一个文件夹，两边绝大多数时候说的是同一类；下面这几种情况按设计就会不同：

| 在哪里 | 类别树 | 成分 |
|---|---|---|
| 游戏、模型缓存、系统区里 | 整个归游戏、数据、程序 | 按文件本身：视频、图片、程序…… |
| 依赖包、编译产物、版本库、开发缓存里 | 代码下面的那一组 | 按文件本身：程序文件、源代码、图片…… |
| 没有类别的文件，在项目、安装的软件、应用数据里 | 跟着那个地方走 | 「认不出扩展名的」 |
| 用户给文件夹指定了类别，或挪过扩展名 | 听用户的 | 不受影响 |
| 选了「都算代码」的项目里 | 全归代码 | 按文件本身 |

`tree.summary` 的 `folder_class` 说得出是哪个文件夹、凭什么归过去的，界面拿它来解释。除去这些，剩下的不同只有几种，加起来不到千分之三：`.csv` 和 `.tsv` 在类别树里总是表格，成分把 1 MB 以上的说成数据文件；安装程序都是 `.exe`，成分按名字分得出；几个只有成分认得的扩展名，类别树说「认不出」。

### 2.9 用在哪里

- **类别统计**：点一个大类展开中级，再点展开细级。滑块停在哪一级，默认就列到哪一级。
- **图例**：只列当前画面里有的，太小的并成「其余」，总数不变。
- **悬停**：一直说到细级（「代码/开发 · Rust」），不管滑块在哪。图例上悬停一级，图上亮起那一级的全部。
- **`describe`**：`by_class` 不动，多一个 `by_kind`，列最大的十几个细级，编号固定。
- **配色**：由另外的样子稿定。这边只保证每一块说得出三级各是什么；界面可以自己决定，放大到以某一类为主的文件夹时改用下一级分色。

## 3. 路径识别库

### 3.1 一条规则

现在认路径的规则散在两处：洞察规则（111 条，TOML，管清理建议）和 `pathclass.rs`（写死在代码里，管归类）。收成一个库，一份 TOML，内置的、用户的、扩展包的都是同一种格式：

```toml
[[place]]
id = "steam-library"
name = "Steam 游戏库"                 # 固定的名字；i18n.en.name 写英文
kind = "game"
paths = ["{Steam,SteamLibrary}/steamapps/common", "steamapps/common"]
signs = ["../appmanifest_*.acf", "../libraryfolders.vdf"]

[[place]]
id = "steam-game"
name = "一个游戏"
kind = "game"
within = "steam-library"              # 只在认得的游戏库里才算
paths = ["*"]

[[place]]
id = "docker-desktop"
name = "Docker Desktop 的数据"
kind = "vm"
paths = ["(AppData/Local)/Docker"]    # 圆括号里是上下文，不算进这一段
signs = ["wsl/", "log/", "run/"]

[[place]]
id = "unity-project"
name = "Unity 工程"
kind = "dev"
holds = ["Assets/ + ProjectSettings/"]  # 名字不限，里面有这些就是
```

| 字段 | 意思 |
|---|---|
| `paths` | 认哪几段，从哪一段起到哪一段止。`^` 是盘的根，最前面的 `/` 是 Linux、macOS 的根（`D:\bin` 不是 Linux 的 `/bin`），`~` 是家目录，`{a,b}` 任选，`*` 是一段里的任意字。最前面圆括号里的只是上下文 |
| `holds` | 名字不限，里面有这些就是。可以单独写，也可以和 `paths` 一起写：家目录在 `Users` 下面认得，备份到别处的，凭里面的 `AppData/Local` 和 `AppData/Roaming` 也认得 |
| `signs` | 旁证，一条成立就行；一条里用 `+` 连的都要有。`/` 结尾是文件夹，`../` 往上一级。`place` 表示位置本身就是旁证：只用于系统自己建、普通程序没有权限建的地方。前面加 `!` 是不能有（`CMakeCache.txt + !CMakeLists.txt`：和源码放在一起编译的，整个文件夹不是编译产物） |
| `within` | 只在另一条认得的里面才算，旁证跟着那一条 |
| `generic` | 泛泛的说法：同一个文件夹有更具体的，让给具体的 |
| `quiet` | 对项目来说：在别的项目里面时不提。其余的：名字是普通词（`build`、`dist`、`bin`），旁证不够时连「名字像」也不提 |
| `closed` | `true`：里面不再认项目、编译产物这些：`node_modules` 里套着几千个「项目」，说出来只是噪音。`"projects"`：只是不认项目（安装软件的地方、应用数据） |
| `many` | 在外面那个地方里有好几个时怎么数（「{n} 个游戏」） |
| `takes` | 里面的文件都算这个大类（游戏、模型缓存） |
| `rest` | 里面没有类别的文件算这个大类（安装的软件） |
| `project` | 这是一个项目，里面的文件按设置 `classes.projects` 算 |
| `leaf` | 里面的代码类文件在类别树里归哪一组（编译产物、依赖包、版本库、开发缓存） |
| `unknown` | 里面那些什么都认不出的文件算什么，给「里面是什么」用（Ollama 的 `blobs` 没有扩展名，可它们是模型权重）。不影响类别树 |

旁证只看名字和文件夹怎么摆，**不读任何文件的内容**。

### 3.2 认得，和名字像

- **认得**：名字对上，而且有旁证；或者在认得的东西里面的固定位置。
- **名字像**：只有名字对上。谁都能建一个叫 Steam 的文件夹，所以只说「名字像 Steam」，不亮起来，不参与归类。
- 两样都带着凭什么，写成话：「里面有 nt_qq 文件夹」「旁边有名字以 appmanifest_ 开头的 .acf 文件」。规则的写法（`*`、`../`）不给用户看；说的是规则里的字，不是找到的那个文件的名字，那里面可能有人的账号。

### 3.3 一条路径给出什么

每一段认得的东西：从第几段到第几段、编号、固定的名字、哪一类、认得还是名字像、凭什么、在哪一段里面。一条路径可以有好几段，外面的在前。

`C:\Program Files (x86)\Steam\steamapps\common\某游戏\Content` 给出：

| 第几段 | 叫什么 | 类 |
|---|---|---|
| 2 | 安装软件的地方 | 软件 |
| 3–5 | Steam 游戏库 | 游戏 |
| 6 | 一个游戏 | 游戏 |

几条规则说的是同一处时：

1. 从同一段开始的，留最长的（路径走到 `common`，就说「Steam 游戏库」，不再另说「Steam」；只走到 `Steam` 时说「Steam」）。
2. 泛泛的让位给具体的：「一个安装的软件」让给「Steam」。
3. 一样长、一样具体的，用户的规则在前，然后内置的，最后是扩展包的。
4. 项目里面同一种的子项目不再说一遍（Rust 工作区里的每个包、CMake 的每个子文件夹）；另一种的说（Rust 项目里的 Node.js 前端）。

图上和路径里用的是同一套取舍，同一个文件夹两边叫法一样（有测试）。

还有两条是拿真盘对出来的：

- 家目录（也包括备份出来的一份）和它的「下载」「文档」这些，里面落了个 `package.json` 也不算项目。
- 只凭**旁边**有什么认的编译产物（`package.json` 旁边的 `dist`），在软件文件夹里不认：那是装好的程序，不是编译出来的。自己里面就有记号的（`target` 里的 `CACHEDIR.TAG`）到哪都认。

**固定的名字和文件夹自己的名字分开给。** 「一个游戏」是固定的话，这个游戏叫什么是文件夹的名字，界面可以一起显示，给 AI 时按文件名的规矩处理。

**不在任何一次扫描里的路径**（比如手动输入的），不去碰磁盘，只按名字说「名字像」：那可能是网络盘，或者只在云端的文件夹。

### 3.4 和清理建议的关系

- 洞察规则里的说明、清理方式、命令留在原处，不并进来，用编号对应。**这个库里没有「能不能删」这一栏**，它的结果也不进清理候选。
- 反过来，这一版不改清理候选：它现在只按名字认。要不要让标着「可直接删」的规则也必须有旁证，是另一件值得做的事，会让候选变少，单独问用户。
- `pathclass.rs` 的归类改成问这个库：游戏、模型缓存、系统、软件、项目各由哪几条规则说了算，写在规则里。原来只按名字就归类的几处（比如任何叫 `steamapps` 的文件夹），以后要有旁证。

### 3.5 谁能加规则

- **用户**：配置文件夹里放 `places/*.toml`，同编号的替换内置的，`enabled = false` 关掉一条。
- **扩展包**：可以加，但只在内置的和用户的都不认得的地方才问它，名字标明来自哪个扩展包；不能用 `place`（自称位置就是证据），不能认盘的根、家目录和「文档」「下载」这类用户文件夹本身，不能给 `leaf`（不能把别人的文件归成「编译产物」）。和现在扩展包的洞察规则一样严。
- 给 AI 的（`describe` 的 `known_places`）只有规则的编号、哪一类、认得还是名字像、到哪个文件夹为止，不给名字。

### 3.6 图标

不用任何商标图标，只用文字和我们自己的通用图标，每一类（`kind`）一个。

### 3.7 怎么算，怎么记

- 扫描完走一遍所有文件夹的名字，用名字的长度和第一个字先筛掉绝大多数，剩下的才核对路径和旁证。只记认得的那些文件夹（编号、占几段、凭哪几样旁证），不给每项加东西。
- 查一条路径时，沿着上级文件夹一路查那张小表。画面上每一块、任意一条路径都这样查，不用提前算好。
- 扫描中途新列出的文件夹随到随认；旁证后来才出现的（父文件夹先列出来，里面的还没列），列到时补认。反过来，旁证被删掉了，就不再认。

## 4. 协议（只加不改）

类型在 `crates/sk-protocol/src/class_tree.rs`、`known.rs`。

**编号和名字**：画面和汇总里都是编号，也就是 `classes.tree` 三个列表里的下标。编号跟着树的 `version` 走，版本不同就重新取一次树（改了类别、文件夹的类别、`classes.projects` 或界面语言时会变）。要长期记住的用文字编号：`code`、`code/source`、`code/rust`。

| 在哪里 | 字段 | 说明 |
|---|---|---|
| `classes.tree`（新方法，无参数） | `version`；`tops`、`mids`、`details`，每项有 `id`、`name`、`up` | `up` 是上一级列表里的下标。`tops` 的顺序和 `classes.get` 一样，所以画面里原来的 `cls` 就是 `tops` 的下标。只有一个细级的中级，两个的 `id` 相同 |
| 画面每一行（新列） | `top` `mid` `detail`（各一个字节，255 是没有），`top_share` `mid_share` `detail_share`（百分之几） | 见第 2.6 节 |
| | `place`（两个字节）、`place_part`（一个字节） | `place` 是画面头 `known` 里的下标加 1，0 是没有；`place_part`：1 是起头那一层，2 是最里一层，一层的地方是 3，中间的是 0 |
| 画面头 | `class_tree` | 上面那几个编号是哪一版的 |
| | `known` | 这幅画面里认得的地方 |
| 画面头的 `root` | `place`、`place_part` | 同一行的意思 |
| 认得的地方 `KnownPlace` | `id`、`name`、`kind`、`sure`、`note`、`why`、`first`、`last`、`pack` | `name` 是规则写好的话，不是文件夹自己的名字；`kind` 是 12 种之一；`sure` 是 `known` 或 `name_only`；`note` 是补充的话（「4 个游戏」）；`why` 一行一条；`first`、`last` 是起头和最里一层的节点；`pack` 是扩展包的名字 |
| `path.marks`（新方法） | 参数 `scan_id`、`nodes`、`paths`；返回 `marks`，先节点后路径 | 每条有 `path`、拆好的 `parts`（盘或 `/` 在最前）、`spans`。一段的 `from`、`to` 是 `parts` 的下标，两头都算；`within` 是外面那一段在 `spans` 里的下标 |
| `tree.node` | `class_at`、`marks` | 悬停卡用：三级各是什么、占几成；路径里认得的几段。比较视图里 `class_at` 是空的 |
| `tree.summary` | `levels`、`marks` | `levels` 有 `version` 和三个列表，每项是编号、文件数、字节数，从大到小，没有的不列 |
| `filter.vocab` | `kinds` | 中级和细级的编号和名字，给补全用 |

老界面和老插件看不到新东西，旧字段一个不变。

## 5. 花多少

拿真实的整盘快照量的（6 个线程，只有名字和大小，没有读盘）：

| | 1268 万项、132.5 万个文件夹 | 322 万项、32.5 万个文件夹 |
|---|---|---|
| 认一遍所有文件夹（161 条规则） | 0.22 秒，认得约 1.8 万处 | 0.07 秒 |
| 连归类一起 | 0.26 秒 | 0.08 秒 |
| 打开后第一幅画面，连上面这些 | 0.30 秒 | 0.09 秒 |
| 之后每一幅（1080p / 4K） | 0.7 / 3.6 毫秒 | 0.5 / 1.6 毫秒 |
| 给每一项定细级（单线程） | 0.12 秒 | 0.04 秒 |
| 查一条路径，连写成文字 | 2.6 微秒 | 1.9 微秒 |
| 扫描途中每来 5 万项更新一次 | 中间值 5.5 毫秒，最长 14 毫秒 | 3.2 毫秒，最长 5.5 毫秒 |
| 实时监控下，一个小文件夹变了一点 | 约 15 毫秒，近一半是把两列复制一份 | 约 4 毫秒 |

- 归类以前每项占 4 个字节，现在 2 个：1268 万项省 25 MB。认得的地方只记那些文件夹，几 MB。
- 途中一点点更新出来的，和扫完从头算的逐项比过，一项不差；实时监控下变了 40 处以后也是。
- 变了什么只重新问那个文件夹、它上面三级和重新列出来的文件夹，不重走整棵树。只有一种情况从头来：原来认得的 `node_modules`、`target` 这类文件夹没了旁证，以前没看的里面要补看。
- 看成分不跟着变：有人看哪个文件夹，才算那个文件夹；大的最多每 10 秒重算一次。

## 6. 写到哪里了

| | 做什么 | 状态 |
|---|---|---|
| 1 | 协议和类型；类别树的数据、编号、用户的类别怎么跟；画面、汇总、节点上的三级 | 有了 |
| 2 | 三种项目规则（设置 `classes.projects`）；看旁边的文件定语言 | 有了（`pathclass.rs`、`classtree/clues.rs`） |
| 3 | 过滤的写法 | 有了，两种语法都认（[filter-syntax.md](filter-syntax.md) 3.7） |
| 4 | 路径识别库：格式、内置清单、旁证、一条路径的几段；`pathclass.rs` 改问它；画面、`path.marks`、`tree.node`、`tree.summary`、`describe` | 有了（`known/`） |
| 5 | 看成分改用这两层：扩展名问类别树，项目的标志和用途问路径识别库 | 有了，只留它自己才用得上的 |
| 6 | 用户的规则 | 有了；改了以后重新打开程序才生效，写错的一条只影响那一条，原因在日志里 |
| 7 | 扩展包的规则 | 还没有：要动插件的清单格式，和插件系统一起定 |

## 附一：类别树的全部取值

「收进来」的是 0.3.8 以前算「其他」的（第 1.2 节）。`other` 下面的扩展名大类仍然是「其他」。

### `video` 视频（3 个中级，9 个细级）

| 中级 | 细级 | 扩展名 | 另外怎么认 |
|---|---|---|---|
| `film` 影片和录像 | `mp4` MP4 | mp4 m4v |  |
|  | `mkv` MKV 和 WebM | mkv mk3d webm |  |
|  | `mov` MOV | mov qt |  |
|  | `avi-wmv` AVI 和 WMV | avi divx wmv asf |  |
|  | `other-film` 其他影片格式 | flv f4v rm rmvb ogv ogm 3gp mpg mpeg mpe m1s |  |
| `broadcast` 摄像机、影碟和电视 | `camera` 摄像机素材 | mts m2ts m2t mxf dv lrv insv braw r3d |  |
|  | `disc` 影碟和电视录像 | vob ts wtv |  |
|  | `stream` 没有封装的视频流 | y4m h264 h265 hevc m2v ivf |  |
| `game-video` 游戏里的视频格式 | `game-video` 游戏里的视频格式 | bik bk2 usm |  |

### `image` 图片（4 个中级，16 个细级）

| 中级 | 细级 | 扩展名 | 另外怎么认 |
|---|---|---|---|
| `picture` 照片和图片 | `jpeg` JPEG | jpg jpeg jfif jpe |  |
|  | `png` PNG | png apng |  |
|  | `heif` HEIC 和 AVIF | heic heif avif |  |
|  | `webp-gif` WebP 和 GIF | webp gif |  |
|  | `tiff` TIFF | tif tiff |  |
|  | `other-picture` 其他图片格式 | bmp jxl jp2 j2k jxr hdp wdp qoi pcx pbm pgm ppm pnm |  |
|  | `icon` 图标和光标 | ico icns cur ani |  |
| `raw` 相机原片 | `canon` 佳能 | cr2 cr3 |  |
|  | `nikon` 尼康 | nef nrw |  |
|  | `sony` 索尼 | arw sr2 srf |  |
|  | `other-raw` 其他原片 | raw dng orf raf rw2 srw x3f pef rwl mrw dcr kdc erf mef mos iiq 3fr |  |
| `design` 设计稿和矢量图 | `photoshop` Photoshop | psd psb |  |
|  | `vector` 矢量图 | svg svgz ai eps emf wmf cdr afdesign |  |
|  | `other-design` 其他设计稿 | xcf kra clip pdn sai afphoto sketch fig xd；**收进来**：indd idml afpub procreate |  |
| `textures` 贴图和 HDR | `texture` 贴图 | dds ktx ktx2 tga |  |
|  | `hdr` HDR | exr hdr |  |

### `audio` 音频（2 个中级，7 个细级）

| 中级 | 细级 | 扩展名 | 另外怎么认 |
|---|---|---|---|
| `sound` 声音 | `mp3` MP3 | mp3 |  |
|  | `aac-opus` AAC、Opus 和 Ogg | aac m4a m4b m4r ogg opus oga weba spx |  |
|  | `lossless` 无损 | flac ape tta wv alp dsf dff |  |
|  | `wave` 未压缩（WAV、AIFF） | wav w64 rf64 aif aiff aifc au caf |  |
|  | `other-sound` 其他声音格式 | wma ac3 amr mp2 voc dts mpc gsm ra mka |  |
| `scores` 乐谱、音色和游戏音频 | `score` MIDI、乐谱和音色 | mid midi xm s3m it sf2；**收进来**：nki nkx ncw sfz |  |
|  | `game-audio` 游戏音频包 | wem bnk；**收进来**：fsb fev xwb bank |  |

### `archive` 压缩包/镜像（3 个中级，8 个细级）

| 中级 | 细级 | 扩展名 | 另外怎么认 |
|---|---|---|---|
| `compressed` 压缩包 | `zip` ZIP | zip zipx |  |
|  | `7z-rar` 7z 和 RAR | 7z 7zip rar |  |
|  | `tar` tar、gz、xz、zst 等 | tar gz tgz bz2 tbz tbz2 xz txz zst tzst lz lzma lz4 lzo br sz cpio xar |  |
|  | `other-archive` 其他压缩包 | cab arj lha lzh zpaq sit sitx |  |
| `image` 光盘和系统镜像 | `disc` 光盘镜像 | iso nrg；**收进来**：cue toast |  |
|  | `system-image` 系统镜像和安装映像 | img dmg wim esd sparseimage；**收进来**：swm ffu |  |
| `vm` 虚拟磁盘 | `disk` 虚拟磁盘 | vhd vhdx avhdx vmdk vdi qcow qcow2 hdd hds |  |
|  | `memory` 虚拟机内存和打包 | vmem vmsn ova xva；**收进来**：vmss vmrs |  |

### `exec` 程序/系统（4 个中级，13 个细级）

| 中级 | 细级 | 扩展名 | 另外怎么认 |
|---|---|---|---|
| `program` 程序文件 | `exe` 可执行程序 | exe com |  |
|  | `library` 程序库 | dll so dylib ocx pyd node winmd tlb mui cpl wasm；**收进来**：asar |  |
|  | `driver` 驱动和系统文件 | sys drv ko efi；**收进来**：cat |  |
| `installer` 安装包 | `windows` Windows 安装包 | msi msp msu msix appx；**收进来**：msixbundle appxbundle |  |
|  | `mobile` 手机应用 | apk aab xapk ipa；**收进来**：apks |  |
|  | `linux` Linux 软件包 | deb rpm snap appimage；**收进来**：flatpak |  |
|  | `java-browser` Java 包和扩展 | jar war ear vsix crx xpi |  |
| `script` 脚本 | `shell` Shell | sh；**收进来**：bash zsh fish |  |
|  | `powershell` PowerShell | ps1；**收进来**：psm1 psd1 |  |
|  | `batch` 批处理 | bat cmd |  |
| `records` 日志、转储和设置 | `log` 日志 | log etl evtx；**收进来**：blf xlog |  |
|  | `dump` 崩溃转储 | dmp mdmp；**收进来**：hdmp |  |
|  | `ini` INI 设置 | ini |  |

### `doc` 文档（4 个中级，11 个细级）

| 中级 | 细级 | 扩展名 | 另外怎么认 |
|---|---|---|---|
| `office` 办公文档 | `pdf` PDF | pdf xps oxps ofd |  |
|  | `word` 文字文档 | doc docx docm dotx dotm odt rtf wps pages hwp |  |
|  | `sheet` 表格 | xls xlsx xlsm xlsb ods et numbers |  |
|  | `table` CSV 等纯文本表格 | csv tsv |  |
|  | `slides` 演示文稿 | ppt pptx pptm odp dps key |  |
|  | `drawing` 图表和笔记 | vsd vsdx odg one |  |
| `ebook` 电子书 | `ebook` 电子书 | epub mobi azw azw3 fb2 djvu chm；**收进来**：cbz cbr kfx |  |
| `text` 文本 | `txt` 纯文本 | txt |  |
|  | `markup` Markdown、LaTeX 等 | md rst org tex |  |
| `mail` 邮件 | `mailbox` 邮箱 | pst ost mbox；**收进来**：nsf |  |
|  | `message` 单封邮件 | eml msg；**收进来**：emlx |  |

### `game` 游戏（3 个中级，5 个细级）

| 中级 | 细级 | 扩展名 | 另外怎么认 |
|---|---|---|---|
| `packs` 资源包 | `packs` 资源包 |  | 认得的游戏文件夹里：资源包的扩展名（pak、ucas、assets、bundle、vpk 等）和没有类别的文件 |
| `program` 程序 | `program` 程序 |  | 认得的游戏文件夹里：本来算程序/系统、代码、数据、文档、压缩包的 |
| `media` 画面和声音 | `video` 视频 |  | 认得的游戏文件夹里：本来算视频的 |
|  | `picture` 图片 |  | 认得的游戏文件夹里：本来算图片的 |
|  | `sound` 声音 |  | 认得的游戏文件夹里：本来算音频的 |

### `code` 代码/开发（5 个中级，40 个细级）

| 中级 | 细级 | 扩展名 | 另外怎么认 |
|---|---|---|---|
| `source` 源代码 | `rust` Rust | rs |  |
|  | `c` C | c | `.h`：旁边有 `.c`、没有 C++ 文件 |
|  | `cpp` C++ | cc cpp cxx hh hpp hxx；**收进来**：inl ipp | `.h`：旁边有 C++ 文件 |
|  | `c-header` C/C++ 头文件（分不出） | h | 旁边和隔壁文件夹都定不了的 `.h` |
|  | `csharp` C# | cs；**收进来**：csproj |  |
|  | `java` Java | java |  |
|  | `kotlin` Kotlin | kt kts |  |
|  | `jvm` Scala 和 Groovy | scala groovy gradle |  |
|  | `go` Go | go |  |
|  | `swift` Swift | swift |  |
|  | `objc` Objective-C | mm | `.m`、`.h`：旁边有 `.mm`、`.xib`、`.pbxproj`、`.storyboard` |
|  | `matlab` MATLAB | **收进来**：mlx | `.m`：旁边有 `.mlx`、`.mat`、`.fig`、`.slx` |
|  | `python` Python | py pyi pyw pyx |  |
|  | `notebook` Jupyter 笔记本 | ipynb |  |
|  | `javascript` JavaScript | js mjs cjs jsx |  |
|  | `typescript` TypeScript | tsx cts | `.ts`、`.mts`：大小不像录像的 |
|  | `web` 网页和样式 | vue svelte css scss sass less；**收进来**：html htm astro |  |
|  | `php` PHP | php |  |
|  | `ruby` Ruby | rb |  |
|  | `perl` Perl | pm | `.pl`：旁边有 `.pm`、`.t`、`.pod` |
|  | `lua` Lua | lua |  |
|  | `r` R 和 Julia | r jl；**收进来**：rmd |  |
|  | `dart` Dart | dart |  |
|  | `functional` 函数式语言 | ex exs erl hs elm clj cljs fsx；**收进来**：ml mli lisp | `.fs`：旁边有 `.fsproj`、`.fsi`、`.fsx` |
|  | `shader` 着色器和 GPU 代码 | **收进来**：glsl hlsl shader cginc usf ush wgsl metal vert frag comp cu cuh cl | `.fs`：旁边有 `.vs`、`.vert`、`.frag` |
|  | `hardware` 硬件描述 | **收进来**：sv svh vhdl vh | `.v`：旁边有 `.sv`、`.vh` |
|  | `build-script` 构建脚本和接口定义 | cmake；**收进来**：proto sln vcxproj thrift bazel mk |  |
|  | `other-code` 其他代码 | vb；**收进来**：asm s f90 f95 nim zig sol tcl v diff patch | 旁边定不了的 `.m` `.pl` `.fs` `.v` `.cl` |
| `build` 编译产物和开发缓存 | `native` 目标文件和库 | o lib a；**收进来**：obj rlib rmeta exp | 旁边有 `.mtl`、`.fbx`、`.stl` 的 `.obj` 不算，那是三维模型 |
|  | `symbols` 调试符号 | pdb；**收进来**：dwo |  |
|  | `bytecode` 字节码 | pyc pyo class |  |
|  | `intermediate` 编译中间文件 | ilk idb pch ipch tlog；**收进来**：iobj ipdb gcda gcno tsbuildinfo |  |
|  | `build-folder` 生成文件夹里的其他文件 |  | 在认得的生成文件夹里（有 `CACHEDIR.TAG` 的 `target`、有 `CMakeCache.txt` 的 `build` 等） |
|  | `dev-cache` 开发缓存 |  | 在认得的工具缓存里（`.next`、`.mypy_cache`、Unity 工程的 `Library`、Unreal 的 `DerivedDataCache`） |
| `packages` 依赖包 | `package-file` 包文件 | whl egg gem nupkg；**收进来**：crate |  |
|  | `installed` 装好的依赖 |  | 在认得的依赖文件夹里（`node_modules`、虚拟环境、`site-packages`） |
| `vcs` 版本库 | `vcs` 版本库 |  | 在 `.git`、`.hg`、`.svn` 里 |
| `in-project` 项目里的其他文件 | `media` 图片、声音和视频 |  | 只在「全算代码」时有 |
|  | `data` 数据和模型 |  | 只在「全算代码」时有 |
|  | `rest` 其余的 |  | 没有类别、跟着项目走的；选「都算代码」时还有文档、程序这些 |

### `data` 数据/模型（4 个中级，12 个细级）

| 中级 | 细级 | 扩展名 | 另外怎么认 |
|---|---|---|---|
| `model` 模型文件 | `weights` 模型权重 | safetensors gguf ggml onnx tflite mlmodel ckpt pt pth；**收进来**：pdparams nemo keras distcp | 库按惯例起名的 `.bin`（`pytorch_model.bin` 等，1 MB 以上） |
|  | `checkpoint` 训练检查点 |  | 权重文件名里有步数（`epoch=3.ckpt`），或在按步数编号的文件夹里（`checkpoint-1000`，隔一层也算），或是优化器状态（`optimizer.pt`） |
| `files` 数据文件 | `records` JSON 和 JSONL | json jsonl ndjson |  |
|  | `columns` 列式表（Parquet、Arrow 等） | parquet arrow feather avro orc |  |
|  | `arrays` 数组和序列化 | h5 hdf5 he5 npy npz pkl pickle joblib tfrecord；**收进来**：mds |  |
|  | `metrics` 训练记录和指标 | **收进来**：tfevents wandb |  |
| `database` 数据库 | `sqlite` SQLite 和 DuckDB | db sqlite sqlite3 db3 duckdb；**收进来**：db-wal db-shm |  |
|  | `server` 服务器数据库 | ibd myd myi mdf ldf ndf dbf；**收进来**：frm |  |
|  | `app-database` 应用数据库 | mdb accdb ldb vscdb realm kdbx；**收进来**：edb |  |
|  | `sql` SQL | sql |  |
| `scientific` 科学数据 | `astronomy` 天文图像 | fits fts fit；**收进来**：xisf ser |  |
|  | `science` 其他科学数据 | nc mat；**收进来**：grib grb dta sav rds rdata dcm nii fastq bam vcf las laz shp gpkg mbtiles |  |

### `other` 其他（4 个中级，10 个细级）

| 中级 | 细级 | 扩展名 | 另外怎么认 |
|---|---|---|---|
| `resources` 字体、资源包和创作工程 | `font` 字体 | ttf otf woff woff2 ttc fon eot pfb |  |
|  | `packed` 打包资源（多见于游戏） | pak pck ucas utoc uasset umap ubulk uexp assets ress ab bundle unity3d vpk bsa ba2 esm esp wad gcf rpf forge cpk psarc xnb mca | 不在认得的游戏里的 |
|  | `model3d` 三维模型和图纸 | blend blend1 fbx stl 3mf step stp iges igs gltf glb usd usda usdc usdz max ma mb c4d ztl zpr dae ply skp dwg dxf f3d sldprt sldasm slddrw ipt iam catpart catproduct 3dm gcode mtl vrm pmx |  |
|  | `project` 剪辑和音乐工程 | prproj aep aepx drp dra veg kdenlive fcpxml fcpbundle mlt wlmp camproj tscproj als flp cpr logicx ptx ptf rpp band aup aup3 sesx |  |
|  | `rom` 游戏镜像 | nes sfc smc gba gbc gb nds 3ds cia nsp nsz xci wbfs rvz z64 n64 v64 chd cso pbp gdi wux wua |  |
| `config` 设置和标记文本 | `config` 设置和标记文本 | xml yaml yml toml cfg conf plist properties srt ass ssa vtt lrc nfo reg lock editorconfig xmp |  |
| `temp` 备份和名字像临时的 | `backup` 备份文件 | bak old vbk vib vrb tib tibx gho ghs mrimg mrbak bkf hbk |  |
|  | `temporary` 名字像临时文件的 | tmp temp crdownload part partial download opdownload aria2 !qb !ut xltd swp incomplete |  |
| `unrecognised` 认不出的 | `no-extension` 没有扩展名 |  | 没有扩展名 |
|  | `unknown` 认不出扩展名 |  | 不在表里的扩展名 |

## 附二：路径识别库的第一批清单

共 161 条。格式见第 3.1 节。Steam 之外的几家启动器、macOS 和部分 Linux 的规则，手头的扫描里没有出现，是按它们通常的样子写的，还没有真的核对过。

### 游戏（`game`，28 条）

| 编号 | 叫什么 | 认哪几段 | 旁证（一条成立就行） |
|---|---|---|---|
| `steam` | Steam | `Steam`、`(~)/.steam/steam` | `steamapps/ + steam.exe`、`steamapps/ + steam.sh`、`steamapps/ + steam.dll`、`steamapps/ + ubuntu12_32/`、`steamapps/ + Steam.AppBundle/`、`steamapps/ + config/ + userdata/` |
| `steam-apps` | Steam 游戏库 | `{Steam,SteamLibrary,steam}/steamapps`、`steamapps` | `appmanifest_*.acf`、`libraryfolders.vdf`、`../libraryfolder.vdf` |
| `steam-library` | Steam 游戏库 | `{Steam,SteamLibrary,steam}/steamapps/common`、`steamapps/common` | `../appmanifest_*.acf`、`../libraryfolders.vdf`、`../../libraryfolder.vdf` |
| `steam-game` | 一个游戏 | 在 `steam-library` 里：`*` | 在认得的里面 |
| `steam-workshop` | Steam 创意工坊内容 | `steamapps/workshop` | `appworkshop_*.acf`、`../appmanifest_*.acf` |
| `steam-compatdata` | Proton 兼容层数据 | `steamapps/compatdata` | `*/pfx/` |
| `epic-launcher` | Epic Games 启动器 | `Epic Games/Launcher` | `Portal/`、`Engine/` |
| `epic-game` | Epic 上的一个游戏 | `(Epic Games)/*` | `.egstore/` |
| `epic-data` | Epic Games 启动器数据 | `(^/ProgramData)/Epic/EpicGamesLauncher` | `Data/Manifests/`、`Data/` |
| `gog-galaxy` | GOG Galaxy | `GOG Galaxy` | `GalaxyClient.exe`、`Dependencies/` |
| `gog-game` | GOG 上的一个游戏 | 名字不限 | `goggame-*.info`、`goggame-*.hashdb` |
| `xbox-game` | Xbox 应用装的一个游戏 | `(XboxGames)/*` | `Content/MicrosoftGame.config`、`Content/appxmanifest.xml` |
| `battle-net` | 战网 | `Battle.net` | `Battle.net.exe`、`Battle.net Launcher.exe` |
| `blizzard-game` | 暴雪的一个游戏 | 名字不限 | `.build.info + Data/`、`.product.db + Data/` |
| `ubisoft-connect` | 育碧 Connect | `Ubisoft Game Launcher` | `UbisoftConnect.exe`、`upc.exe` |
| `ubisoft-game` | 育碧的一个游戏 | 名字不限 | `uplay_install.manifest`、`uplay_install.state` |
| `ea-game` | EA 的一个游戏 | `({EA Games,Origin Games})/*` | `__Installer/` |
| `riot` | Riot 启动器和游戏 | `Riot Games` | `Riot Client/` |
| `mihoyo-launcher` | 米哈游启动器 | `{miHoYo Launcher,HoYoPlay}` | `launcher.exe`、`games/` |
| `mihoyo-game` | 一个游戏 | 在 `mihoyo-launcher` 里：`games/*` | 在认得的里面 |
| `hypergryph-launcher` | 鹰角启动器 | `Hypergryph Launcher` | `Launcher.exe`、`games/` |
| `hypergryph-game` | 一个游戏 | 在 `hypergryph-launcher` 里：`games/*` | 在认得的里面 |
| `wegame` | WeGame | `WeGame` | `wegame.exe`、`tgp_daemon.exe` |
| `unity-game` | Unity 做的游戏或程序 | 名字不限 | `UnityPlayer.dll + *_Data/`、`%.exe + %_Data/`、`UnityPlayer.so + *_Data/` |
| `unreal-game` | Unreal 做的游戏或程序 | 名字不限 | `Engine/Binaries/ + */Content/Paks/` |
| `godot-game` | Godot 做的游戏或程序 | 名字不限 | `%.exe + %.pck` |
| `minecraft` | Minecraft | `.minecraft`、`minecraft` | `versions/ + libraries/`、`launcher_profiles.json`、`saves/ + options.txt` |
| `saved-games` | 游戏存档 | `(~)/Saved Games`、`(~/{Documents,OneDrive*/Documents})/{My Games,Paradox Interactive}` | 位置本身 |

### 开发（`dev`，39 条）

| 编号 | 叫什么 | 认哪几段 | 旁证（一条成立就行） |
|---|---|---|---|
| `git-repo` | Git 仓库的数据 | `.git`、`*.git` | `HEAD + objects/ + refs/` |
| `svn-hg-data` | SVN 或 Mercurial 版本库 | `.svn`、`.hg` | `wc.db`、`entries`、`pristine/`、`store/`、`requires` |
| `unity-project` | Unity 工程 | 名字不限 | `Assets/ + ProjectSettings/` |
| `unreal-project` | Unreal 工程 | 名字不限 | `*.uproject` |
| `godot-project` | Godot 工程 | 名字不限 | `project.godot` |
| `cargo-project` | Rust 项目 | 名字不限 | `Cargo.toml` |
| `node-project` | Node.js 项目 | 名字不限 | `package.json + node_modules/`、`package.json + .git/`、`package.json + src/`、`package.json + tsconfig.json` |
| `python-project` | Python 项目 | 名字不限 | `pyproject.toml`、`setup.py`、`requirements.txt + *.py` |
| `go-project` | Go 项目 | 名字不限 | `go.mod` |
| `dotnet-project` | .NET 或 Visual Studio 解决方案 | 名字不限 | `*.sln`、`*.slnx`、`*.csproj`、`*.vcxproj` |
| `java-project` | Java 或 Kotlin 项目 | 名字不限 | `pom.xml`、`settings.gradle`、`settings.gradle.kts`、`build.gradle`、`build.gradle.kts` |
| `cmake-project` | CMake 项目 | 名字不限 | `CMakeLists.txt` |
| `xcode-project` | Xcode 工程 | 名字不限 | `*.xcodeproj/`、`*.xcworkspace/ + *.swift`、`*.xcworkspace/ + Podfile` |
| `project` | 一个项目 | 名字不限 | `.git/`、`.git`、`.hg/`、`.svn/`、`package.json`、`composer.json`、`Gemfile`、`pubspec.yaml`、`Package.swift`、`mix.exs`、`deno.json`、`meson.build`、`*.fsproj`、`*.vbproj` |
| `node-modules` | Node.js 依赖 | `node_modules` | `.package-lock.json`、`.modules.yaml`、`.yarn-integrity`、`.pnpm/`、`.bin/`、`../package.json`、`*/package.json`、`@*/*/package.json` |
| `python-venv` | Python 虚拟环境 | 名字不限 | `pyvenv.cfg` |
| `conda-env` | conda 环境 | 名字不限 | `conda-meta/` |
| `site-packages` | Python 依赖 | `site-packages`、`dist-packages` | `*.dist-info/`、`*.egg-info/`、`pip/` |
| `cargo-target` | Rust 编译输出 | `target` | `.rustc_info.json`、`CACHEDIR.TAG`、`../Cargo.toml` |
| `maven-target` | Maven 编译输出 | `target` | `../pom.xml` |
| `cmake-build` | CMake 编译输出 | 名字不限 | `CMakeCache.txt + !CMakeLists.txt` |
| `gradle-build` | Gradle 编译输出 | `build` | `../build.gradle`、`../build.gradle.kts` |
| `msbuild-output` | .NET 或 C++ 编译输出 | `{bin,obj,x64,Debug,Release}` | `../*.csproj`、`../*.vcxproj`、`../*.fsproj` |
| `js-build` | 前端编译输出 | `{dist,build,out,.next,.nuxt,.output,.svelte-kit,.turbo,.parcel-cache,.vite,.angular}` | `../package.json` |
| `python-build` | Python 打包输出 | `{build,dist}` | `../setup.py`、`../pyproject.toml` |
| `xcode-derived` | Xcode 编译输出 | `(Developer)/Xcode/DerivedData` | `*/info.plist`、`ModuleCache.noindex/` |
| `bun` | Bun | `.bun` | `install/`、`bin/` |
| `rustup` | Rust 工具链 | `.rustup` | `toolchains/` |
| `conda-root` | conda | `{anaconda3,miniconda3,miniforge3,mambaforge,Anaconda3,Miniconda3}` | `conda-meta/ + pkgs/` |
| `homebrew` | Homebrew | `/opt/homebrew`、`(/home)/linuxbrew/.linuxbrew`、`(Library/Caches)/Homebrew` | `Cellar/`、`downloads/` |
| `vscode` | VS Code 的数据 | `({AppData/Roaming,.config,Application Support})/{Code,Code - Insiders,VSCodium}` | `User/` |
| `cursor` | Cursor 的数据 | `({AppData/Roaming,.config,Application Support})/Cursor` | `User/` |
| `vscode-extensions` | VS Code 类编辑器的扩展 | `{.vscode,.vscode-insiders,.vscode-server,.vscode-oss,.cursor,.windsurf,.antigravity,.trae}` | `extensions/extensions.json`、`extensions/ + argv.json`、`cli/` |
| `jetbrains` | JetBrains 开发工具的数据 | `JetBrains` | `Toolbox/`、`{IntelliJIdea,IdeaIC,PyCharm,CLion,Rider,WebStorm,GoLand,RustRover,DataGrip,PhpStorm}*/`、`Shared/` |
| `android-sdk` | Android SDK | `Android/Sdk`、`Android/sdk` | `platform-tools/`、`build-tools/`、`platforms/` |
| `unity-editors` | Unity 编辑器 | `Unity/Hub/Editor` | `*/Editor/` |
| `unreal-engine` | Unreal 引擎 | `UE_*` | `Engine/Binaries/` |
| `visual-studio` | Visual Studio | `Microsoft Visual Studio` | `Installer/`、`20??/` |
| `windows-sdk` | Windows SDK | `Windows Kits` | `1?/`、`8.1/` |

### 缓存（`cache`，26 条）

| 编号 | 叫什么 | 认哪几段 | 旁证（一条成立就行） |
|---|---|---|---|
| `steam-shadercache` | Steam 着色器缓存 | `steamapps/shadercache` | `../appmanifest_*.acf` |
| `unity-library` | Unity 工程的缓存 | 在 `unity-project` 里：`Library`、`Temp`、`Obj` | 在认得的里面 |
| `unreal-generated` | Unreal 工程生成的文件 | 在 `unreal-project` 里：`{Intermediate,DerivedDataCache,Binaries}` | 在认得的里面 |
| `pycache` | Python 字节码缓存 | `__pycache__` | `*.pyc` |
| `python-tool-cache` | Python 工具缓存 | `{.mypy_cache,.pytest_cache,.ruff_cache}` | `CACHEDIR.TAG`、`.gitignore` |
| `visual-studio-cache` | Visual Studio 缓存 | `.vs` | `../*.sln`、`../*.slnx`、`*/v1?/` |
| `gradle-local` | Gradle 项目缓存 | `.gradle` | `../build.gradle`、`../settings.gradle`、`../build.gradle.kts`、`../settings.gradle.kts` |
| `pip-cache` | pip 下载缓存 | `(AppData/Local)/pip`、`(.cache)/pip`、`(Library/Caches)/pip` | `cache/`、`http/`、`http-v2/`、`wheels/` |
| `uv-cache` | uv 缓存 | `(AppData/Local)/uv/cache`、`(.cache)/uv` | `CACHEDIR.TAG`、`wheels-v*/`、`archive-v*/` |
| `npm-cache` | npm 缓存 | `npm-cache`、`.npm` | `_cacache/` |
| `pnpm-store` | pnpm 仓库 | `pnpm/store`、`.pnpm-store`、`pnpm-store` | `v*/files/`、`v*/index/`、`v*/index.db` |
| `yarn-cache` | Yarn 缓存 | `Yarn/Cache`、`(.cache)/yarn` | `v*/` |
| `cargo-home` | Cargo（Rust 包缓存） | `.cargo` | `registry/`、`bin/` |
| `go-modules` | Go 模块缓存 | `go/pkg/mod` | `cache/` |
| `go-build` | Go 编译缓存 | `go-build` | `trim.txt`、`testexpire.txt` |
| `maven-repository` | Maven 本地仓库 | `.m2` | `repository/`、`settings.xml` |
| `gradle-home` | Gradle 缓存 | `(~)/.gradle` | `caches/`、`wrapper/` |
| `nuget` | NuGet 包缓存 | `.nuget` | `packages/` |
| `compiler-cache` | 编译器缓存（ccache、sccache） | `{ccache,.ccache,sccache}` | `ccache.conf`、`CACHEDIR.TAG`、`0/ + 1/ + a/` |
| `triton-cache` | Triton 编译缓存 | `(~)/.triton` | `cache/`、`dump/` |
| `lightroom-previews` | Lightroom 预览缓存 | `*Previews.lrdata` | `previews.db`、`root-pixels.db` |
| `adobe-media-cache` | Adobe 媒体缓存 | `(Adobe/Common)/{Media Cache Files,Media Cache}` | `*.cfa`、`*.pek`、`*.mcdb` |
| `user-cache` | 应用的缓存 | 在 `home` 里：`.cache`、`Library/Caches` | 在认得的里面 |
| `gpu-shader-cache` | 显卡着色器缓存 | `(NVIDIA)/{DXCache,GLCache,OptixCache}`、`(AMD)/{DxCache,DxcCache,GLCache,VkCache}`、`(NVIDIA Corporation)/NV_Cache` | `*.nvph`、`*.toc`、`*.bin`、`*.parc` |
| `d3d-shader-cache` | 显卡着色器缓存 | `(AppData/Local)/D3DSCache` | 位置本身 |
| `driver-unpacked` | 解开的显卡驱动安装包 | `^/{NVIDIA,AMD}` | `DisplayDriver/`、`*/setup.exe`、`*/Setup.exe` |

### 虚拟机和容器（`vm`，13 条）

| 编号 | 叫什么 | 认哪几段 | 旁证（一条成立就行） |
|---|---|---|---|
| `android-avd` | Android 模拟器 | `(.android)/avd` | `*.avd/` |
| `docker-desktop` | Docker Desktop 的数据 | `(AppData/Local)/Docker`、`(Library/Containers)/com.docker.docker` | `wsl/`、`log/`、`run/`、`Data/vms/` |
| `docker-engine` | Docker 引擎的数据 | `(/var/lib)/docker` | `overlay2/`、`image/`、`containers/` |
| `docker-registry` | Docker 镜像仓库 | `docker/registry/v2` | `blobs/ + repositories/` |
| `containerd` | containerd 的数据 | `containerd` | `io.containerd.content.v1.content/`、`io.containerd.metadata.v1.bolt/` |
| `podman` | Podman 容器 | `containers` | `storage/overlay/`、`storage/overlay-layers/`、`storage/libpod/` |
| `wsl-distro` | WSL 的磁盘 | 名字不限 | `ext4.vhdx` |
| `virtualbox` | VirtualBox 虚拟机 | 名字不限 | `*.vbox` |
| `vmware` | VMware 虚拟机 | 名字不限 | `*.vmx` |
| `hyper-v` | Hyper-V 虚拟机 | 名字不限 | `Virtual Machines/*.vmcx`、`Virtual Machines/ + Virtual Hard Disks/` |
| `parallels` | Parallels 虚拟机 | `*.pvm` | `config.pvs` |
| `utm` | UTM 虚拟机 | `*.utm` | `config.plist` |
| `vagrant` | Vagrant | `.vagrant.d`、`.vagrant` | `boxes/`、`machines/` |

### 本地 AI（`ai`，9 条）

| 编号 | 叫什么 | 认哪几段 | 旁证（一条成立就行） |
|---|---|---|---|
| `training-run` | 一次模型训练的输出 | 名字不限 | `events.out.tfevents.*`、`trainer_state.json`、`wandb/latest-run/`、`wandb/run-*/`、`wandb/offline-run-*/` |
| `ollama` | Ollama 的模型 | `.ollama` | `models/manifests/`、`models/blobs/` |
| `lm-studio` | LM Studio 的模型 | `.lmstudio`、`(.cache)/lm-studio` | `models/`、`extensions/` |
| `huggingface` | Hugging Face 缓存 | `(.cache)/huggingface` | `hub/`、`datasets/`、`modules/`、`download/` |
| `huggingface-model` | Hugging Face 上的一个模型 | `models--*--*` | `snapshots/`、`refs/ + blobs/` |
| `huggingface-dataset` | Hugging Face 上的一个数据集 | `datasets--*--*` | `snapshots/`、`refs/ + blobs/` |
| `torch-cache` | PyTorch 缓存 | `(.cache)/torch` | `hub/`、`kernels/` |
| `sd-webui` | Stable Diffusion WebUI | 名字不限 | `webui.py + models/ + extensions/` |
| `comfyui` | ComfyUI | 名字不限 | `comfy/ + custom_nodes/ + models/` |

### 浏览器（`browser`，6 条）

| 编号 | 叫什么 | 认哪几段 | 旁证（一条成立就行） |
|---|---|---|---|
| `chrome` | Chrome 的用户数据 | `Google/Chrome/User Data`、`(.config)/google-chrome`、`(Application Support)/Google/Chrome` | `Local State` |
| `edge` | Edge 的用户数据 | `Microsoft/Edge/User Data`、`(.config)/microsoft-edge`、`(Application Support)/Microsoft Edge` | `Local State` |
| `brave` | Brave 的用户数据 | `BraveSoftware/Brave-Browser/User Data`、`BraveSoftware/Brave-Browser` | `Local State` |
| `chromium` | Chromium 的用户数据 | `Chromium/User Data`、`(.config)/chromium`、`(Application Support)/Chromium` | `Local State` |
| `browser-data` | 浏览器的用户数据 | 名字不限 | `Local State + Default/Preferences` |
| `firefox` | Firefox 的用户数据 | `Mozilla/Firefox`、`.mozilla/firefox`、`(Application Support)/Firefox` | `profiles.ini`、`Profiles/` |

### 聊天（`chat`，7 条）

| 编号 | 叫什么 | 认哪几段 | 旁证（一条成立就行） |
|---|---|---|---|
| `wechat` | 微信的聊天文件 | `WeChat Files`、`xwechat_files` | `All Users/`、`all_users/`、`wxid_*/`、`Applet/` |
| `qq` | QQ 的聊天文件 | `Tencent Files` | `*/nt_qq/`、`*/Image/`、`nt_qq/` |
| `telegram` | Telegram 的数据 | `Telegram Desktop`、`TelegramDesktop` | `tdata/` |
| `discord` | Discord 的数据 | `discord` | `Local Storage/`、`app-*/` |
| `feishu` | 飞书的数据 | `LarkShell` | `sdk_storage/`、`aha/` |
| `dingtalk` | 钉钉的数据 | `DingTalk` | `*_v2/`、`globalStorage/`、`log/` |
| `slack` | Slack 的数据 | `({AppData/Roaming,.config,Application Support})/Slack` | `Local Storage/`、`storage/` |

### 云盘（`cloud`，4 条）

| 编号 | 叫什么 | 认哪几段 | 旁证（一条成立就行） |
|---|---|---|---|
| `dropbox` | Dropbox 同步文件夹 | `Dropbox*` | `.dropbox.cache/`、`.dropbox` |
| `nextcloud` | Nextcloud 同步文件夹 | 名字不限 | `.sync_*.db`、`._sync_*.db` |
| `syncthing` | Syncthing 同步文件夹 | 名字不限 | `.stfolder/`、`.stfolder` |
| `baidu-netdisk` | 百度网盘的下载 | `BaiduNetdiskDownload` | `*.baiduyun.p.downloading`、`*.baiduyun.p.downloading.cfg` |

### 照片和影音（`media`，5 条）

| 编号 | 叫什么 | 认哪几段 | 旁证（一条成立就行） |
|---|---|---|---|
| `lightroom` | Lightroom 目录库 | 名字不限 | `*.lrcat` |
| `photos-library` | 「照片」图库 | `*.photoslibrary` | `database/`、`originals/` |
| `camera-card` | 相机存储卡的内容 | `DCIM` | `1???????/`、`Camera/` |
| `bluray` | 蓝光影碟 | `BDMV` | `STREAM/ + PLAYLIST/` |
| `dvd` | DVD 影碟 | `VIDEO_TS` | `VIDEO_TS.IFO` |

### 备份（`backup`，2 条）

| 编号 | 叫什么 | 认哪几段 | 旁证（一条成立就行） |
|---|---|---|---|
| `ios-backup` | iPhone、iPad 的备份 | `MobileSync/Backup` | `*/Manifest.db`、`*/Info.plist` |
| `windows-image-backup` | Windows 系统映像备份 | `^/WindowsImageBackup` | `*/MediaId`、`*/Catalog/` |

### 软件（`software`，9 条）

| 编号 | 叫什么 | 认哪几段 | 旁证（一条成立就行） |
|---|---|---|---|
| `program-files` | 安装软件的地方 | `^/Program Files`、`^/Program Files (x86)`、`/Applications`、`/opt` | 位置本身 |
| `installed-program` | 一个安装的软件 | `(^/{Program Files,Program Files (x86)})/*` | `*.exe`、`*/*.exe`、`*/*/*.exe` |
| `program-data` | 软件的公用数据 | `^/ProgramData` | 位置本身 |
| `windowsapps` | 应用商店的应用 | `WindowsApps` | `*_8wekyb3d8bbwe/`、`*__8wekyb3d8bbwe/` |
| `appdata` | 软件的用户数据 | 在 `home` 里：`AppData/{Local,Roaming,LocalLow}`、`AppData`、`Library`、`.local/share`、`.local`、`.config` | 在认得的里面 |
| `store-app-data` | 一个商店应用的数据 | `(AppData/Local/Packages)/*` | `LocalState/`、`AC/`、`Settings/` |
| `snap` | Snap 软件包 | `(/var/lib)/snapd`、`/snap` | `snaps/`、`bin/` |
| `flatpak` | Flatpak 软件 | `(/var/lib)/flatpak`、`(.local/share)/flatpak` | `app/ + runtime/`、`repo/` |
| `mac-app` | 一个 Mac 应用 | `*.app` | `Contents/Info.plist` |

### 系统（`system`，13 条）

| 编号 | 叫什么 | 认哪几段 | 旁证（一条成立就行） |
|---|---|---|---|
| `windows` | Windows 系统 | `^/Windows` | `System32/ + explorer.exe`、`System32/ + WinSxS/` |
| `winsxs` | Windows 组件存储 | 在 `windows` 里：`WinSxS` | 在认得的里面 |
| `windows-installer` | 安装程序的缓存 | 在 `windows` 里：`Installer` | 在认得的里面 |
| `windows-update` | Windows 更新 | 在 `windows` 里：`SoftwareDistribution` | 在认得的里面 |
| `windows-old` | 旧的 Windows | `^/Windows.old` | `Windows/`、`WINDOWS/` |
| `home` | 用户的家目录 | `(^/{Users,home})/*`、`(/{Users,home})/*`、`/root`，或者名字不限 | `NTUSER.DAT`、`AppData/`、`.bashrc`、`.profile`、`Library/ + Documents/`；名字不限时：`NTUSER.DAT + AppData/`、`AppData/Local/ + AppData/Roaming/`、`Library/Preferences/ + Library/Caches/ + Documents/` |
| `temp` | 临时文件夹 | `(AppData/Local)/Temp`、`/tmp`、`(/var)/tmp`、`(^/Windows)/Temp` | 位置本身 |
| `recycle-bin` | 回收站 | `^/$Recycle.Bin`、`^/$RECYCLE.BIN`、`.Trash-*`、`(.local/share)/Trash`、`(~)/.Trash` | `S-1-5-*/`、`files/ + info/`、位置本身 |
| `system-volume-information` | 还原点和卷影副本 | `^/System Volume Information` | 位置本身 |
| `ntfs-metadata` | NTFS 的元数据 | `^/$NTFS*` | 位置本身 |
| `linux-system` | 系统的程序和配置 | `/{usr,etc,lib,lib64,bin,sbin,boot}` | 位置本身 |
| `linux-state` | 系统和服务的数据 | `/var` | `lib/ + log/` |
| `macos-system` | macOS 系统 | `/{System,Library}` | `CoreServices/`、`Library/CoreServices/`、`Library/`、`Application Support/` |
