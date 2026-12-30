//! What each file class holds: the middle classes and the details (docs/class-tree-and-places.md, appendix 1,
//! says how the ones without extensions are told). An extension stands in the class that
//! `sk_protocol::classes` puts it in; those of `other` are in none there.
//!
//! Ids are for good: filters are written with them. New ones may come, none is renamed.

/// (id, Chinese name, English name, extensions)
pub type Detail = (&'static str, &'static str, &'static str, &'static str);
/// (id, Chinese name, English name, its details)
pub type Mid = (&'static str, &'static str, &'static str, &'static [Detail]);

/// (id of the class, its middle classes)
pub const TOPS: &[(&str, &[Mid])] = &[
    (
        "video",
        &[
            (
                "film",
                "影片和录像",
                "Films",
                &[
                    ("mp4", "MP4", "MP4", "mp4 m4v"),
                    ("mkv", "MKV 和 WebM", "MKV and WebM", "mkv mk3d webm"),
                    ("mov", "MOV", "MOV", "mov qt"),
                    ("avi-wmv", "AVI 和 WMV", "AVI and WMV", "avi divx wmv asf"),
                    (
                        "other-film",
                        "其他影片格式",
                        "Other film formats",
                        "flv f4v rm rmvb ogv ogm 3gp mpg mpeg mpe m1s",
                    ),
                ],
            ),
            (
                "broadcast",
                "摄像机、影碟和电视",
                "Cameras, discs and TV",
                &[
                    (
                        "camera",
                        "摄像机素材",
                        "Camera footage",
                        "mts m2ts m2t mxf dv lrv insv braw r3d",
                    ),
                    (
                        "disc",
                        "影碟和电视录像",
                        "Discs and TV recordings",
                        "vob ts wtv",
                    ),
                    (
                        "stream",
                        "没有封装的视频流",
                        "Bare video streams",
                        "y4m h264 h265 hevc m2v ivf",
                    ),
                ],
            ),
            (
                "game-video",
                "游戏里的视频格式",
                "Game video formats",
                &[(
                    "game-video",
                    "游戏里的视频格式",
                    "Game video formats",
                    "bik bk2 usm",
                )],
            ),
        ],
    ),
    (
        "image",
        &[
            (
                "picture",
                "照片和图片",
                "Pictures",
                &[
                    ("jpeg", "JPEG", "JPEG", "jpg jpeg jfif jpe"),
                    ("png", "PNG", "PNG", "png apng"),
                    ("heif", "HEIC 和 AVIF", "HEIC and AVIF", "heic heif avif"),
                    ("webp-gif", "WebP 和 GIF", "WebP and GIF", "webp gif"),
                    ("tiff", "TIFF", "TIFF", "tif tiff"),
                    (
                        "other-picture",
                        "其他图片格式",
                        "Other picture formats",
                        "bmp jxl jp2 j2k jxr hdp wdp qoi pcx pbm pgm ppm pnm",
                    ),
                    (
                        "icon",
                        "图标和光标",
                        "Icons and cursors",
                        "ico icns cur ani",
                    ),
                ],
            ),
            (
                "raw",
                "相机原片",
                "Camera raw",
                &[
                    ("canon", "佳能", "Canon", "cr2 cr3"),
                    ("nikon", "尼康", "Nikon", "nef nrw"),
                    ("sony", "索尼", "Sony", "arw sr2 srf"),
                    (
                        "other-raw",
                        "其他原片",
                        "Other camera raw",
                        "raw dng orf raf rw2 srw x3f pef rwl mrw dcr kdc erf mef mos iiq 3fr",
                    ),
                ],
            ),
            (
                "design",
                "设计稿和矢量图",
                "Design and vector",
                &[
                    ("photoshop", "Photoshop", "Photoshop", "psd psb"),
                    (
                        "vector",
                        "矢量图",
                        "Vector images",
                        "svg svgz ai eps emf wmf cdr afdesign",
                    ),
                    (
                        "other-design",
                        "其他设计稿",
                        "Other design files",
                        "xcf kra clip pdn sai afphoto sketch fig xd indd idml afpub procreate",
                    ),
                ],
            ),
            (
                "textures",
                "贴图和 HDR",
                "Textures and HDR",
                &[
                    ("texture", "贴图", "Textures", "dds ktx ktx2 tga"),
                    ("hdr", "HDR", "HDR", "exr hdr"),
                ],
            ),
        ],
    ),
    (
        "audio",
        &[
            (
                "sound",
                "声音",
                "Sound",
                &[
                    ("mp3", "MP3", "MP3", "mp3"),
                    (
                        "aac-opus",
                        "AAC、Opus 和 Ogg",
                        "AAC, Opus and Ogg",
                        "aac m4a m4b m4r ogg opus oga weba spx",
                    ),
                    (
                        "lossless",
                        "无损",
                        "Lossless",
                        "flac ape tta wv alp dsf dff",
                    ),
                    (
                        "wave",
                        "未压缩（WAV、AIFF）",
                        "Uncompressed (WAV, AIFF)",
                        "wav w64 rf64 aif aiff aifc au caf",
                    ),
                    (
                        "other-sound",
                        "其他声音格式",
                        "Other sound formats",
                        "wma ac3 amr mp2 voc dts mpc gsm ra mka",
                    ),
                ],
            ),
            (
                "scores",
                "乐谱、音色和游戏音频",
                "Scores, instruments and game audio",
                &[
                    (
                        "score",
                        "MIDI、乐谱和音色",
                        "MIDI, trackers and sound fonts",
                        "mid midi xm s3m it sf2 nki nkx ncw sfz",
                    ),
                    (
                        "game-audio",
                        "游戏音频包",
                        "Game audio banks",
                        "wem bnk fsb fev xwb bank",
                    ),
                ],
            ),
        ],
    ),
    (
        "archive",
        &[
            (
                "compressed",
                "压缩包",
                "Archives",
                &[
                    ("zip", "ZIP", "ZIP", "zip zipx"),
                    ("7z-rar", "7z 和 RAR", "7z and RAR", "7z 7zip rar"),
                    (
                        "tar",
                        "tar、gz、xz、zst 等",
                        "tar, gz, xz, zst …",
                        "tar gz tgz bz2 tbz tbz2 xz txz zst tzst lz lzma lz4 lzo br sz cpio xar",
                    ),
                    (
                        "other-archive",
                        "其他压缩包",
                        "Other archives",
                        "cab arj lha lzh zpaq sit sitx",
                    ),
                ],
            ),
            (
                "image",
                "光盘和系统镜像",
                "Disc and system images",
                &[
                    ("disc", "光盘镜像", "Disc images", "iso nrg cue toast"),
                    (
                        "system-image",
                        "系统镜像和安装映像",
                        "System images",
                        "img dmg wim esd sparseimage swm ffu",
                    ),
                ],
            ),
            (
                "vm",
                "虚拟磁盘",
                "Virtual disks",
                &[
                    (
                        "disk",
                        "虚拟磁盘",
                        "Virtual disks",
                        "vhd vhdx avhdx vmdk vdi qcow qcow2 hdd hds",
                    ),
                    (
                        "memory",
                        "虚拟机内存和打包",
                        "VM memory and appliances",
                        "vmem vmsn ova xva vmss vmrs",
                    ),
                ],
            ),
        ],
    ),
    (
        "exec",
        &[
            (
                "program",
                "程序文件",
                "Program files",
                &[
                    ("exe", "可执行程序", "Executables", "exe com"),
                    (
                        "library",
                        "程序库",
                        "Libraries",
                        "dll so dylib ocx pyd node winmd tlb mui cpl wasm asar",
                    ),
                    (
                        "driver",
                        "驱动和系统文件",
                        "Drivers and system files",
                        "sys drv ko efi cat",
                    ),
                ],
            ),
            (
                "installer",
                "安装包",
                "Installers",
                &[
                    (
                        "windows",
                        "Windows 安装包",
                        "Windows installers",
                        "msi msp msu msix appx msixbundle appxbundle",
                    ),
                    ("mobile", "手机应用", "Mobile apps", "apk aab xapk ipa apks"),
                    (
                        "linux",
                        "Linux 软件包",
                        "Linux packages",
                        "deb rpm snap appimage flatpak",
                    ),
                    (
                        "java-browser",
                        "Java 包和扩展",
                        "Java archives and extensions",
                        "jar war ear vsix crx xpi",
                    ),
                ],
            ),
            (
                "script",
                "脚本",
                "Scripts",
                &[
                    ("shell", "Shell", "Shell", "sh bash zsh fish"),
                    ("powershell", "PowerShell", "PowerShell", "ps1 psm1 psd1"),
                    ("batch", "批处理", "Batch files", "bat cmd"),
                ],
            ),
            (
                "records",
                "日志、转储和设置",
                "Logs, dumps and settings",
                &[
                    ("log", "日志", "Logs", "log etl evtx blf xlog"),
                    ("dump", "崩溃转储", "Crash dumps", "dmp mdmp hdmp"),
                    ("ini", "INI 设置", "INI settings", "ini"),
                ],
            ),
        ],
    ),
    (
        "doc",
        &[
            (
                "office",
                "办公文档",
                "Office",
                &[
                    ("pdf", "PDF", "PDF", "pdf xps oxps ofd"),
                    (
                        "word",
                        "文字文档",
                        "Word processing",
                        "doc docx docm dotx dotm odt rtf wps pages hwp",
                    ),
                    (
                        "sheet",
                        "表格",
                        "Spreadsheets",
                        "xls xlsx xlsm xlsb ods et numbers",
                    ),
                    ("table", "CSV 等纯文本表格", "CSV and the like", "csv tsv"),
                    (
                        "slides",
                        "演示文稿",
                        "Presentations",
                        "ppt pptx pptm odp dps key",
                    ),
                    (
                        "drawing",
                        "图表和笔记",
                        "Diagrams and notes",
                        "vsd vsdx odg one",
                    ),
                ],
            ),
            (
                "ebook",
                "电子书",
                "E-books",
                &[(
                    "ebook",
                    "电子书",
                    "E-books",
                    "epub mobi azw azw3 fb2 djvu chm cbz cbr kfx",
                )],
            ),
            (
                "text",
                "文本",
                "Text",
                &[
                    ("txt", "纯文本", "Plain text", "txt"),
                    (
                        "markup",
                        "Markdown、LaTeX 等",
                        "Markdown, LaTeX …",
                        "md rst org tex",
                    ),
                ],
            ),
            (
                "mail",
                "邮件",
                "Mail",
                &[
                    ("mailbox", "邮箱", "Mailboxes", "pst ost mbox nsf"),
                    ("message", "单封邮件", "Single messages", "eml msg emlx"),
                ],
            ),
        ],
    ),
    (
        "game",
        &[
            (
                "packs",
                "资源包",
                "Asset packs",
                &[("packs", "资源包", "Asset packs", "")],
            ),
            (
                "program",
                "程序",
                "Programs",
                &[("program", "程序", "Programs", "")],
            ),
            (
                "media",
                "画面和声音",
                "Pictures and sound",
                &[
                    ("video", "视频", "Video", ""),
                    ("picture", "图片", "Pictures", ""),
                    ("sound", "声音", "Sound", ""),
                ],
            ),
        ],
    ),
    (
        "code",
        &[
            (
                "source",
                "源代码",
                "Source code",
                &[
                    ("rust", "Rust", "Rust", "rs"),
                    ("c", "C", "C", "c"),
                    ("cpp", "C++", "C++", "cc cpp cxx hh hpp hxx inl ipp"),
                    (
                        "c-header",
                        "C/C++ 头文件（分不出）",
                        "C/C++ headers (either)",
                        "h",
                    ),
                    ("csharp", "C#", "C#", "cs csproj"),
                    ("java", "Java", "Java", "java"),
                    ("kotlin", "Kotlin", "Kotlin", "kt kts"),
                    (
                        "jvm",
                        "Scala 和 Groovy",
                        "Scala and Groovy",
                        "scala groovy gradle",
                    ),
                    ("go", "Go", "Go", "go"),
                    ("swift", "Swift", "Swift", "swift"),
                    ("objc", "Objective-C", "Objective-C", "mm"),
                    ("matlab", "MATLAB", "MATLAB", "mlx"),
                    ("python", "Python", "Python", "py pyi pyw pyx"),
                    ("notebook", "Jupyter 笔记本", "Jupyter notebooks", "ipynb"),
                    ("javascript", "JavaScript", "JavaScript", "js mjs cjs jsx"),
                    ("typescript", "TypeScript", "TypeScript", "tsx cts"),
                    (
                        "web",
                        "网页和样式",
                        "Web pages and styles",
                        "vue svelte css scss sass less html htm astro",
                    ),
                    ("php", "PHP", "PHP", "php"),
                    ("ruby", "Ruby", "Ruby", "rb"),
                    ("perl", "Perl", "Perl", "pm"),
                    ("lua", "Lua", "Lua", "lua"),
                    ("r", "R 和 Julia", "R and Julia", "r jl rmd"),
                    ("dart", "Dart", "Dart", "dart"),
                    (
                        "functional",
                        "函数式语言",
                        "Functional languages",
                        "ex exs erl hs elm clj cljs fsx ml mli lisp",
                    ),
                    (
                        "shader",
                        "着色器和 GPU 代码",
                        "Shaders and GPU code",
                        "glsl hlsl shader cginc usf ush wgsl metal vert frag comp cu cuh cl",
                    ),
                    (
                        "hardware",
                        "硬件描述",
                        "Hardware description",
                        "sv svh vhdl vh",
                    ),
                    (
                        "build-script",
                        "构建脚本和接口定义",
                        "Build scripts and interfaces",
                        "cmake proto sln vcxproj thrift bazel mk",
                    ),
                    (
                        "other-code",
                        "其他代码",
                        "Other code",
                        "vb asm s f90 f95 nim zig sol tcl v diff patch",
                    ),
                ],
            ),
            (
                "build",
                "编译产物和开发缓存",
                "Build output and caches",
                &[
                    (
                        "native",
                        "目标文件和库",
                        "Object files and libraries",
                        "o lib a obj rlib rmeta exp",
                    ),
                    ("symbols", "调试符号", "Debug symbols", "pdb dwo"),
                    ("bytecode", "字节码", "Bytecode", "pyc pyo class"),
                    (
                        "intermediate",
                        "编译中间文件",
                        "Intermediate files",
                        "ilk idb pch ipch tlog iobj ipdb gcda gcno tsbuildinfo",
                    ),
                    (
                        "build-folder",
                        "生成文件夹里的其他文件",
                        "Other files in build folders",
                        "",
                    ),
                    ("dev-cache", "开发缓存", "Development caches", ""),
                ],
            ),
            (
                "packages",
                "依赖包",
                "Dependencies",
                &[
                    (
                        "package-file",
                        "包文件",
                        "Package files",
                        "whl egg gem nupkg crate",
                    ),
                    ("installed", "装好的依赖", "Installed dependencies", ""),
                ],
            ),
            (
                "vcs",
                "版本库",
                "Version control",
                &[("vcs", "版本库", "Version control", "")],
            ),
            (
                "in-project",
                "项目里的其他文件",
                "Other files in projects",
                &[
                    ("media", "图片、声音和视频", "Pictures, sound and video", ""),
                    ("data", "数据和模型", "Data and models", ""),
                    ("rest", "其余的", "The rest", ""),
                ],
            ),
        ],
    ),
    (
        "data",
        &[
            (
                "model",
                "模型文件",
                "Model files",
                &[
                    (
                        "weights",
                        "模型权重",
                        "Model weights",
                        "safetensors gguf ggml onnx tflite mlmodel ckpt pt pth pdparams nemo keras distcp",
                    ),
                    ("checkpoint", "训练检查点", "Training checkpoints", ""),
                ],
            ),
            (
                "files",
                "数据文件",
                "Data files",
                &[
                    (
                        "records",
                        "JSON 和 JSONL",
                        "JSON and JSONL",
                        "json jsonl ndjson",
                    ),
                    (
                        "columns",
                        "列式表（Parquet、Arrow 等）",
                        "Column stores (Parquet, Arrow …)",
                        "parquet arrow feather avro orc",
                    ),
                    (
                        "arrays",
                        "数组和序列化",
                        "Arrays and serialised data",
                        "h5 hdf5 he5 npy npz pkl pickle joblib tfrecord mds",
                    ),
                    (
                        "metrics",
                        "训练记录和指标",
                        "Training logs and metrics",
                        "tfevents wandb",
                    ),
                ],
            ),
            (
                "database",
                "数据库",
                "Databases",
                &[
                    (
                        "sqlite",
                        "SQLite 和 DuckDB",
                        "SQLite and DuckDB",
                        "db sqlite sqlite3 db3 duckdb db-wal db-shm",
                    ),
                    (
                        "server",
                        "服务器数据库",
                        "Server databases",
                        "ibd myd myi mdf ldf ndf dbf frm",
                    ),
                    (
                        "app-database",
                        "应用数据库",
                        "App databases",
                        "mdb accdb ldb vscdb realm kdbx edb",
                    ),
                    ("sql", "SQL", "SQL", "sql"),
                ],
            ),
            (
                "scientific",
                "科学数据",
                "Scientific data",
                &[
                    (
                        "astronomy",
                        "天文图像",
                        "Astronomy images",
                        "fits fts fit xisf ser",
                    ),
                    (
                        "science",
                        "其他科学数据",
                        "Other scientific data",
                        "nc mat grib grb dta sav rds rdata dcm nii fastq bam vcf las laz shp gpkg mbtiles",
                    ),
                ],
            ),
        ],
    ),
    (
        "other",
        &[
            (
                "resources",
                "字体、资源包和创作工程",
                "Fonts, packs and creative work",
                &[
                    (
                        "font",
                        "字体",
                        "Fonts",
                        "ttf otf woff woff2 ttc fon eot pfb",
                    ),
                    (
                        "packed",
                        "打包资源（多见于游戏）",
                        "Packed assets (mostly of games)",
                        "pak pck ucas utoc uasset umap ubulk uexp assets ress ab bundle unity3d vpk bsa ba2 esm esp wad gcf rpf forge cpk psarc xnb mca",
                    ),
                    (
                        "model3d",
                        "三维模型和图纸",
                        "3D models and drawings",
                        "blend blend1 fbx stl 3mf step stp iges igs gltf glb usd usda usdc usdz max ma mb c4d ztl zpr dae ply skp dwg dxf f3d sldprt sldasm slddrw ipt iam catpart catproduct 3dm gcode mtl vrm pmx",
                    ),
                    (
                        "project",
                        "剪辑和音乐工程",
                        "Editing and music projects",
                        "prproj aep aepx drp dra veg kdenlive fcpxml fcpbundle mlt wlmp camproj tscproj als flp cpr logicx ptx ptf rpp band aup aup3 sesx",
                    ),
                    (
                        "rom",
                        "游戏镜像",
                        "Game images",
                        "nes sfc smc gba gbc gb nds 3ds cia nsp nsz xci wbfs rvz z64 n64 v64 chd cso pbp gdi wux wua",
                    ),
                ],
            ),
            (
                "config",
                "设置和标记文本",
                "Settings and markup",
                &[(
                    "config",
                    "设置和标记文本",
                    "Settings and markup",
                    "xml yaml yml toml cfg conf plist properties srt ass ssa vtt lrc nfo reg lock editorconfig xmp",
                )],
            ),
            (
                "temp",
                "备份和名字像临时的",
                "Backups and temporary-looking",
                &[
                    (
                        "backup",
                        "备份文件",
                        "Backup files",
                        "bak old vbk vib vrb tib tibx gho ghs mrimg mrbak bkf hbk",
                    ),
                    (
                        "temporary",
                        "名字像临时文件的",
                        "Files named like temporary ones",
                        "tmp temp crdownload part partial download opdownload aria2 !qb !ut xltd swp incomplete",
                    ),
                ],
            ),
            (
                "unrecognised",
                "认不出的",
                "Not recognised",
                &[
                    ("no-extension", "没有扩展名", "No extension", ""),
                    ("unknown", "认不出扩展名", "Unknown extension", ""),
                ],
            ),
        ],
    ),
];
