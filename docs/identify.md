# 按内容识别文件类型

平时 SpaceKnife 只看名字、位置和大小就把文件归类，从不读内容。有些文件这样认不出来：没有扩展名的，扩展名没人认识的，扩展名写错的。用户点了「识别实际类型」，或者在命令行明确给了路径时，程序读这几个文件开头和结尾的少量字节，说它**看起来是**什么、有多大把握、和扩展名对不对得上。

我们只陈述看到的事实，不说有没有毒，不担保，不替用户决定。

## 1. 怎样认

`crates/sk-identify`：不打开文件，不保存状态，没有依赖；给它字节，它给结论。依次看三样：

1. **签名**（`signatures.rs`）：格式在固定位置留下的记号，约 300 条，再加上需要对照几处才算数的（ZIP 里面是什么、PE 是程序还是动态库还是驱动、分区表、tar 的校验和、连续两帧 MP3……）。有签名就以签名为准。二进制格式的记号碰上从头到尾都是文本的文件不算：一段以「AC10」开头的笔记不是 AutoCAD 图纸。太短的记号（JPEG XL 的两个字节）只在扩展名也这么说时才算。
2. **模型**（`model.rs`）：没有签名的，主要是源代码和文本，交给 Google Magika 的模型 `standard_v3_3`。它的答案要和字节对得上才算：说是文本的，字节必须是文本；说是 PNG 而没有 PNG 签名的，不算。把握的门槛比 Magika 自己的高：没有别的旁证时要 0.9（Magika 大多是 0.5），`latex`、`pascal`、`ignorefile` 要 0.95（和 Magika 一样）；扩展名也对得上时 0.5。
3. **扩展名**：内容看不出来时，照扩展名说，把握写得很低。

认错比认不出更糟，所以拿不准就说认不出。

| 依据 `basis` | 意思 |
|---|---|
| `signature` | 内容里有这种格式的记号 |
| `model` | 模型从内容判断 |
| `text` | 内容是文本，看不出是哪一种 |
| `extension` | 内容没说明什么，只是按扩展名 |

和扩展名的关系 `extension`：`none` 没有扩展名；`unknown` 不认识这个扩展名；`agrees` 对得上；`differs` 对不上；`unchecked` 内容不足以判断。源代码之间互相很像，不会因为「.ts 看着像 JavaScript」就说对不上；`.bin`、`.dat` 这类扩展名本来就什么都没说，也不会说对不上。

类型的名字和标识在 `kinds.rs`：前 214 个和 Magika 的标签一致，其余是我们自己的，例如虚拟硬盘（VHDX、VHD、VMDK、VDI、QCOW2）、磁盘和分区映像、模型文件、数据库、游戏资源包。每种类型归入一个内置的文件类别。

认不了的，如实记在这里：

- 固定大小的 VHD 只在结尾有记号；VMDK 的 `-flat` 数据文件没有记号，看它的内容（通常是「整个磁盘的映像」）。
- 光盘映像（ISO）的记号在第 32 KB 处，Btrfs 的在第 64 KB 处：开头是空的、或者扩展名是 `.iso` 时，才去那里多看一页（4 KB）。
- 加密容器（VeraCrypt）和随机数据没有区别。
- Unreal 的 `.ucas`、很多游戏自己的格式没有记号。

## 2. 为什么不直接用官方的库

官方的 Rust 库 `magika` 2.0.0-rc.1 用通用的推理引擎 tract。模型本身很小（一层查表、一层卷积、取最大、一层全连接），所以我们自己写了这一个模型的计算，约 150 行，权重用官方的，存成 16 位。2026-12-28 量的：

| | 官方库 | `sk-identify` |
|---|---|---|
| 每份程序多出（Windows x64） | 17.2 MB；按体积优化 11.5 MB | 1.8 MB（权重 1.6 MB） |
| 压缩以后（zip / 安装包的 LZMA） | 6.9 / 5.4 MB | 约 1.5 MB |
| 依赖 | 143 个包，其中一个已经没人维护（RUSTSEC-2024-0436） | 0 |
| 读取范围 | 小于 64 KB 的整个读，签名部分最多读开头 64 KB 和结尾一段 | 开头 4 KB、结尾 4 KB |
| 载入 | 约 5 毫秒 | 约 2 毫秒 |
| 认一个文件 | 约 5 毫秒 | 约 5 毫秒 |
| 内存峰值比空程序多（提交） | 17 MB | 4.6 MB |

一个便携包里有三份程序都带着后端，所以官方库会让它多出约 20 MB，现在是约 5 MB；安装包里是两份，多约 3 MB。整个接进程序以后，`spaceknife-cli.exe` 从 32.2 MB 变成 34.4 MB（含第 8 节的细节），启动时间没有变化。

**算得一样吗**：用官方仓库自己的测试样本（`tests_data`，953 个，没有拿来调过判定）对照，949 个有模型分数，首选类型不同的 3 个，过没过官方门槛不同的 2 个，单项分数最多差 0.036。3 个首选不同的，两边的把握都不到 0.35，谁也不会说出来；2 个过门槛不同的，分数都贴着 0.5。差别来自 16 位的舍入（试过每行带一个缩放的 16 位整数，没有更好；用 32 位权重时差别最多 0.002，每份程序再多 1.5 MB）。另有 3,707 个仓库文件、npm 包和编译产物，首选没有一次不同。

**认得准吗**：官方样本去掉扩展名后，757 个和官方库结论相同。其余 196 个大多是我们没收的冷门格式，或者说法不同（同一个文件，官方说 ZIP，我们说 OpenDocument 文档）；没有我们说成另一种格式的。官方样本里「看着像其实不是」的 30 个，没有误认。仓库文件和 npm 包两千多个，「和扩展名对不上」一个都没报。只用签名的现成库在 2,709 个仓库文件和 178 个造的二进制样本上，`infer` 认对 271 个和 99 个，`file-format` 375 个和 128 个，我们的签名是 641 个和 178 个，再加上模型认出的 1,902 个（错 2 个）。造的样本用来调过判定，不能当准确率。

**对坏文件稳吗**：2,600 多万个随机的、篡改过的、截断的文件，没有一次崩溃（`cargo test -p sk-identify --test contents -- --ignored` 再跑一分钟）。x64 用 AVX2（没有时用普通指令）、ARM64 用 NEON，结果相同。

## 3. 读什么，不读什么

`crates/sk-core/src/identify/`：把字节交给上面那个 crate 之前的一切。

**什么时候读**：只在用户点了、或者明确给出了哪几个文件时。扫描、统计、画图、清理规则都不读内容，也不会自动触发识别。

**读多少**：每个文件开头 4 KB、结尾 4 KB。有些格式的细节（第 8 节）不在头尾，再按页读，**一个文件最多多读 16 页（64 KB）**，这是硬上限（`crates/sk-identify/src/source.rs`），文件里写什么都改不了。字节用完就丢，不写盘，不进日志，不进协议：结果里只有结论。

**不读的**（结果的 `state` 说明原因）：

| `state` | 情况 |
|---|---|
| `online` | 内容只在云端、脱机，或者文件在云盘（Google Drive、rclone 这类）上：读了就会下载。先看扫描结果的标记，再看文件现在的属性（`cloud::contents_here_on_disk`，见 [places.md](places.md) 第 3 节），打开时还告诉 Windows 不许取回（`FILE_FLAG_OPEN_NO_RECALL`） |
| `not_file` | 文件夹、链接、管道、设备；`\\.\…`、`\\服务器\pipe\…` 和 `/proc`、`/sys`、`/dev` 下的，连属性都不问 |
| `denied` `busy` `missing` `error` | 没有权限；别的程序独占着；不在了；系统报错 |
| `empty` | 空文件 |

局域网盘和网络盘上的文件照读（每个 8 KB，最多 72 KB 的流量）。

**不留痕迹**：不改内容、不改修改时间。上次访问时间：Linux 用 `O_NOATIME`（只有文件的主人可以，别人的文件按系统的规矩来）；Windows 只在系统开着「记录上次访问时间」时，才多要一个「改属性」的权限，用来告诉系统这个句柄不更新访问时间，要不到就照常读；macOS 没有办法阻止，按系统的规矩来。

**不抢磁盘**：遵守磁盘负载上限（和扫描用同一个限速器，只在读的那一下占名额，多读的每一页也排队；用户暂停了扫描时不等它），磁盘和处理器都用低优先级，同时最多 4 个文件，一次请求最多 500 个文件，几个请求排队，一个一个来。随时能取消：正在看的看完就停。

**记住结论**：按文件标识（卷和文件号）、大小、修改时间、扩展名记住最近 4,096 个结论，只在内存里。文件没变过，再问一次不读内容。

**模型**：第一个需要它的文件才载入（约 1.5 毫秒、3 MB），一分钟没用就放掉。启动时什么都不做。

## 4. 接口

协议方法 `identify.files`（`crates/sk-protocol/src/identify.rs`）：给一个扫描里的节点、或者绝对路径，最多 500 个；按给的顺序回每一个的 `state`、类型 `kind` 和名字 `name`、文件类别 `class_id`、依据 `basis`、把握 `confidence`（0–1）和 `sure`（`high` ≥ 0.9，`medium` ≥ 0.6，`low`）、扩展名和它通常是什么、两者的关系 `extension_match`，能直接显示的一句话 `text`，以及细节 `details` 和文件里的文字 `texts`（第 8 节）。`$/cancel` 取消。

类别 `class_id` 跟着用户自己的文件类别表走：用户把 `iso` 挪到了别的类别，认出来的 ISO 也算那一类。

命令行：

```bash
spaceknife-cli identify <文件>…          # 一个文件一行
spaceknife-cli identify --json <文件>…   # 同协议的结果
```

```text
账单.pdf：扩展名是 .pdf（PDF 文档），看起来是 Windows 程序（把握 100%）
sha256-0a1b2c：看起来是大语言模型（GGUF）（把握 100%）
    架构：qwen3
    参数量：81.9 亿
    量化：Q4_K_M
    上下文长度：40,960
    名称：“Qwen3 8B”
```

全部看过（包括空文件）时退出码是 0，有读不了的是 1。

## 5. 和官方库对照

`tools/identify-compare` 是一个独立的小工程，同时用官方的 `magika` 库和我们的 `sk-identify` 看同一批文件，列出每一处不同。它要下载约 140 个依赖、编译几分钟，所以不在工作区里，CI 也不跑，手动用：

```bash
cargo run --release --manifest-path tools/identify-compare/Cargo.toml -- <文件夹>
```

- 只读文件，不跟着链接走；`--limit N` 只看前 N 个，`--tsv 文件` 把每个文件的两边结论写成表。
- **只比模型**的部分必须一致：首选类型、过没过官方门槛、是不是两边都用了模型、我们有没有在官方认为把握不够时说出来。有不同时退出码是 1，逐个列出两边的分数；分数很低或贴着门槛的是舍入，别的要查清楚。
- **比结论**的部分两边的签名不一样，本来就会不同，按「官方说的 → 我们说的」归类列出来，供人看：重点看我们说成了**另一种**格式的。
- 合适的文件夹：官方仓库的 `tests_data`（<https://github.com/google/magika>）、本仓库、`node_modules`。

改了 `sk-identify` 的签名或判定以后也跑一遍。

## 6. 换模型

Magika 出了新模型时，按这个顺序做：

1. **换依赖**：`tools/identify-compare/Cargo.toml` 里的 `magika` 改成新版本，编译一次，新的权重就下载到了 Cargo 的目录里（`~/.cargo/registry/src/*/magika-tract-runtime-*`）。
2. **转权重**：`python crates/sk-identify/magika/convert.py <那个目录> --new`。它先核对张量的形状和运算和 `src/model.rs` 写的是不是同一套：
   - 一样：直接转成 16 位，写出 `.f16le`。改文件名、脚本里的 `SOURCE`（新权重的 SHA-256）和 `src/model.rs` 里引用的文件名；
   - 不一样：先照新的结构改 `src/model.rs`（开头的常数：两头各取多少字节、嵌入宽度、卷积宽度和个数、类型数 `LABELS`），再改脚本里的 `SHAPES`、`OPERATIONS`。
3. **换类型表**：`cargo run --release --manifest-path tools/identify-compare/Cargo.toml -- --make-tests` 重写 `tests/data/labels.txt`（类型的名字和顺序）和 `official.bin`（官方给十个样本的分数）。`src/kinds.rs` 开头那一段要和 `labels.txt` 同样的顺序；多出来的类型补上类别、中英文名字和扩展名。
4. **看门槛**：官方 `src/model.rs` 里的 `THRESHOLDS`，大于 0.9 的写进 `src/lib.rs` 的 `STRICT_LABELS`。新类型里带固定记号的，加进 `MARKED_LABELS`，并确认 `src/signatures.rs` 有它的签名。
5. **看取样**：官方 `src/input.rs` 的 `extract_features` 有没有变（去掉头尾空白、少于 8 字节不用模型），`src/lib.rs` 的 `features` 要一样。
6. **跑测试**：`cargo test -p sk-identify`（分数要和官方的对得上，加 `--release -- --ignored` 是一分钟的坏文件），再跑第 5 节的对照。
7. **改文字**：`magika/NOTICE.md` 的版本号和改动、`apps/desktop/scripts/prepare-bundle.mjs` 里的模型名、本文第 2 节的数字。

## 7. 许可证

模型的权重、类型的名字和顺序、取样的方法来自 Magika（Apache-2.0，Google LLC）。许可证原文和「改了什么」在 `crates/sk-identify/magika`；打包时写进 `licenses/THIRD-PARTY-rust.txt`。所有的包（Tauri 的安装包和便携包，Electron 的 rpm、AppImage 和便携包）都从 `apps/desktop/scripts/prepare-bundle.mjs` 生成的这一份拿，少了 Magika 的许可证或改动说明，打包会停下来。

## 8. 细节

认出类型以后，再从文件头里读出最能说明问题的几项：这个模型是什么、量化到多少；虚拟硬盘名义上多大、依不依赖另一个文件；这张天文图是亮场还是暗场。代码在 `crates/sk-identify/src/details/`。

### 两种字段，永远分开

| | `details` | `texts` |
|---|---|---|
| 是什么 | 数字、时间、是或否，和**程序自己的词表**里的词 | 文件里写的自由文字：模型名、作者、拍摄对象、相机型号、卷标 |
| 从哪来 | 词只能是编译在程序里的常量（`Value::Word(&'static str)`），文件里的字进不来，由类型系统保证 | 原样来自文件；去掉控制字符、看不见的字符和改变书写方向的字符，合成一行，最多 120 字 |
| 谁能用 | 界面、过滤、分类、清理规则、插件、AI 助手 | **只给界面**，当纯文本显示，注明是文件里写的。不给插件，不给 AI：文件可以在里面写给 AI 的指令 |

比如 GGUF 的架构名在文件里也是一段文字：在我们的架构表里的，进 `details`；不在的，只作为 `texts` 里的 `model.architecture_name`。

### 规矩

- **读不出来就不写，不猜。** 从总大小推算出来的，单独叫「约」（`model.parameters_about`）。
- **只解析格式，不运行。** pickle 只逐个跨过操作码、收集里面的名字，不创建任何对象，不调用任何函数。
- 文件不可信：长度、个数、偏移先核对再用，循环有固定上限，不按文件说的大小分配内存。4,800 多万个改坏的真文件没有一次崩溃（`cargo test --release -p sk-identify --test details -- --ignored` 再跑一分钟）。
- 字段名（`key`）是给规则和插件用的接口：只增加，不改名，不改意思。

### 每种格式多读多少

大多数在头尾 8 KB 里就有。需要多读的（每页 4 KB，总上限 16 页）：

| 格式 | 多读 | 为什么 |
|---|---|---|
| safetensors | 最多 15 页 | 张量表在开头，大模型的表很长；超过上限时只按读到的部分说，参数量改用「约」 |
| PyTorch | 最多约 14 页 | 名字在压缩包里的 `data.pkl`：长的只读头尾各 24 KB，在里面找优化器的字段 |
| GGUF | 最多 15 页 | 一般 0–1 页。信息排在词表后面的读不到：有的工具重新量化时会把量化方式挪到最后，这时就不写 |
| VHDX | 3 页 | 大小和类型在第 192 KB 处的表指向的地方 |
| ISO、Btrfs | 1–2 页 | 记号和信息在第 32 KB、第 64 KB 处 |
| GPT 磁盘映像 | 最多 4 页 | 128 个分区项 |
| FITS、XISF | 最多 15 页 | 文件头有长有短 |
| 照片（TIFF、RAW、JPEG） | 一般 0–3 页 | 目录和尺寸的位置由文件头指出 |
| MP4、MOV、MKV 等 | 一般 0–2 页 | 只跳着看每一块的开头，不读索引表 |
| SQLite | 0–7 页 | 表多时，表的清单分在几页里 |

### 固定取值（`details`）

| 字段 | 含义 | 取值 |
|---|---|---|
| `model.part` | 是什么 | `language_model` `checkpoint` `diffusion` `lora` `vae` `controlnet` `text_encoder` `embedding` `optimizer` `adapter` `projector` `vocabulary` `importance_matrix` |
| `model.content` | 内容 | `weights` 权重；`training` 训练检查点，带优化器状态 |
| `model.architecture` | 架构 | 程序里列着的架构名（`llama`、`qwen3`……），不在表里的不给 |
| `model.parameters` | 参数量 | 个数 |
| `model.parameters_about` | 参数量（约） | 个数 |
| `model.quantization` | 量化 | `Q4_K_M`、`F16`…… |
| `model.dtype` | 数据类型 | `f32` `f16` `bf16` `f8`…… |
| `model.context` | 上下文长度 | 个数 |
| `model.experts` | 专家数 | 个数 |
| `model.tensors` | 张量数 | 个数 |
| `model.library` | 来自 | `pytorch` `scikit-learn` `xgboost`…… |
| `model.opset` | ONNX 运算集版本 | 数 |
| `array.dtype` | 数据类型 | 同上 |
| `array.items` | 元素数 | 个数 |
| `disk.size` | 名义大小 | 字节 |
| `disk.layout` | 分配方式 | `fixed` 固定；`dynamic` 动态；`differencing` 差异盘 |
| `disk.parent` | 依赖另一个磁盘文件（父盘） | 是 / 否 |
| `disk.encrypted` | 加密 | 是 |
| `disk.snapshots` | 内部快照数 | 个数 |
| `disk.images` | 映像数 | 个数 |
| `disk.table` | 分区表 | `gpt` `mbr` |
| `disk.partitions` | 分区数 | 个数 |
| `disk.bootable` | 可启动 | 是 / 否 |
| `disk.created` | 制作时间 | 时间 |
| `filesystem.type` | 文件系统 | `ntfs` `exfat` `fat32` `fat` `ext4` `ext3` `ext2` `xfs` `btrfs` |
| `archive.compression` | 压缩方式 | `none` `xpress` `lzx` `lzms` |
| `image.width` | 宽 | 像素 |
| `image.height` | 高 | 像素 |
| `image.channels` | 通道数 | 个数 |
| `image.bits` | 位深 | 数 |
| `image.frame` | 类型 | `light` 亮场；`dark` 暗场；`flat` 平场；`bias` 偏置；`dark_flat` |
| `image.master` | 已合成的主校准帧 | 是 |
| `image.stacked` | 叠加张数 | 个数 |
| `image.filter` | 滤镜 | `L` `R` `G` `B` `Ha` `OIII` `SII` `Hb` `NII` `clear` `dual_band` |
| `image.exposure` | 曝光 | 秒 |
| `image.binning` | 像素合并 | 数 |
| `image.sensor_temperature` | 传感器温度 | 摄氏度 |
| `image.taken` | 拍摄时间 | 时间 |
| `image.maker` | 相机厂商 | 程序里列着的厂商 |
| `media.duration` | 时长 | 秒 |
| `media.video` | 视频编码 | `h264` `hevc` `av1` `vp9` `prores`…… |
| `media.audio` | 音频编码 | `aac` `opus` `flac` `mp3` `pcm`…… |
| `media.width` | 宽 | 像素 |
| `media.height` | 高 | 像素 |
| `media.frames` | 帧数 | 个数 |
| `media.channels` | 声道数 | 个数 |
| `media.sample_rate` | 采样率 | 赫兹 |
| `database.program` | 属于 | `firefox` `chromium` `lightroom` `apple_photos`…… |
| `database.application` | 应用编号 | 编号 |
| `database.free` | 空页（整理后可收回） | 字节 |
| `program.machine` | 处理器 | `x64` `arm64` `x86` `universal`…… |
| `program.runtime` | 运行环境 | `dotnet` |
| `program.signature` | 带有签名（没有验证） | 是 / 否（只看有没有，不验证） |
| `dump.content` | 转储内容 | `full` `kernel` `small` `automatic` |
| `dump.bugcheck` | 停止代码 | 编号 |
| `dump.taken` | 转储时间 | 时间 |

时间是从 1970 年起的秒数，按文件里写的（天文图一般是世界时，相机是当地时间），不换算时区。

以后的分类和清理规则可以直接用，例如：`model.content = training`（训练检查点；用 Adam 一类优化器时，优化器状态通常占一大半）、`image.frame = dark` 且 `image.master` 没有（还没合成的暗场）、`disk.parent = true`（删了它依赖的父盘就打不开）、`database.free` 很大（整理一下就能收回）、`dump.content = full`。

### 文件里的文字（`texts`）

| 字段 | 含义 |
|---|---|
| `model.title` | 名称 |
| `model.author` | 作者 |
| `model.architecture_name` | 架构（文件里写的） |
| `disk.parent_name` | 父盘 |
| `disk.label` | 卷标 |
| `disk.comment` | 备注 |
| `image.camera` | 相机 |
| `image.telescope` | 望远镜 |
| `image.object` | 拍摄对象 |
| `image.filter_name` | 滤镜（文件里写的） |
| `media.title` | 标题 |
| `package.name` | 软件包 |

### 怎样核对的

`tests/data/real.bin` 是 76 个真文件压成的样本，只留下影响结论的字节（`examples/pack.rs`）。文件由通常做这种文件的程序造出来：PyTorch、safetensors、qemu-img、xorriso、mkfs、sgdisk、wimlib、astropy、tifffile、Pillow、SQLite、ffmpeg；答案和这些程序自己说的逐项对过（影音对 ffprobe，磁盘对 `qemu-img info`）。GGUF、XISF、SER、ONNX、CR3、PSD、内存转储和 rpm 没有现成的程序可用，是按格式手写的，还没有拿真文件核对过。
