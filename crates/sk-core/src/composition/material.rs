//! What a file is, as far as its name, extension and size tell, to say what folders are made of. It
//! goes by the rows of the class tree ([`crate::classtree`]), which the user's classes don't change,
//! and knows some extensions more.
//!
//! An extension that two kinds of file share is told apart by what a scan knows of the file: its
//! size (`.ts`, `.fit`, `.vhd`), its name (`.bin`), or what lies beside it (`.obj`).

use crate::classes::looks_like_stream;
use crate::classtree;
use crate::i18n::t;

macro_rules! fixed {
    ($(#[$m:meta])* $name:ident { $($(#[$vm:meta])* $v:ident = $id:literal,)* }) => {
        $(#[$m])*
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
        #[repr(u8)]
        pub enum $name { $($(#[$vm])* $v),* }
        impl $name {
            pub const ALL: &'static [$name] = &[$($name::$v),*];
            /// The fixed name other programs see.
            pub fn as_str(self) -> &'static str {
                match self { $($name::$v => $id),* }
            }
        }
    };
}
pub(crate) use fixed;

fixed! {
    /// What a file is.
    Material {
        Weights = "model_weights",
        Checkpoint = "training_checkpoints",
        TrainLog = "training_logs",
        Dataset = "data_files",
        Science = "scientific_data",
        Astro = "astronomy_images",
        RawPhoto = "raw_photos",
        Picture = "pictures",
        Video = "video",
        VideoProject = "video_projects",
        Audio = "audio",
        AudioProject = "audio_projects",
        Design = "design_files",
        Model3d = "models_3d",
        Source = "source_code",
        /// what version control keeps of a project's past
        History = "version_history",
        Build = "build_output",
        Package = "code_packages",
        Program = "programs",
        Installer = "installers",
        GameAsset = "game_assets",
        Rom = "game_images",
        VmDisk = "virtual_disks",
        DiskImage = "disk_images",
        Archive = "archives",
        Backup = "backups",
        Database = "databases",
        Log = "logs",
        Dump = "crash_dumps",
        Document = "documents",
        Ebook = "ebooks",
        Text = "text_and_settings",
        Font = "fonts",
        Mail = "mail",
        Map = "map_data",
        Medical = "medical_images",
        Genome = "genome_data",
        Temp = "temporary_files",
        /// by where they lie, for files that nothing else is known of
        AppData = "app_data",
        GameData = "game_data",
        Chat = "chat_data",
        Cache = "cache_data",
        System = "system_data",
        /// an extension that isn't in the table
        Unknown = "unknown_extension",
        NoExtension = "no_extension",
    }
}

pub const MATERIALS: usize = Material::ALL.len();

impl Material {
    /// The name in the interface language.
    pub fn label(self) -> &'static str {
        match self {
            Material::Weights => t("模型权重"),
            Material::Checkpoint => t("训练检查点"),
            Material::TrainLog => t("训练记录"),
            Material::Dataset => t("数据文件"),
            Material::Science => t("科学数据"),
            Material::Astro => t("天文图像"),
            Material::RawPhoto => t("照片原片"),
            Material::Picture => t("图片"),
            Material::Video => t("视频"),
            Material::VideoProject => t("剪辑工程"),
            Material::Audio => t("音频"),
            Material::AudioProject => t("音乐工程和音色"),
            Material::Design => t("设计稿"),
            Material::Model3d => t("三维模型和图纸"),
            Material::Source => t("源代码"),
            Material::History => t("版本历史（Git 等）"),
            Material::Build => t("编译产物"),
            Material::Package => t("开发包"),
            Material::Program => t("程序文件"),
            Material::Installer => t("安装包"),
            Material::GameAsset => t("打包资源（多见于游戏）"),
            Material::Rom => t("游戏镜像"),
            Material::VmDisk => t("虚拟磁盘"),
            Material::DiskImage => t("光盘和系统镜像"),
            Material::Archive => t("压缩包"),
            Material::Backup => t("备份文件"),
            Material::Database => t("数据库"),
            Material::Log => t("日志"),
            Material::Dump => t("崩溃转储"),
            Material::Document => t("文档"),
            Material::Ebook => t("电子书"),
            Material::Text => t("文本和配置"),
            Material::Font => t("字体"),
            Material::Mail => t("邮件"),
            Material::Map => t("地图数据"),
            Material::Medical => t("医学影像"),
            Material::Genome => t("基因数据"),
            Material::Temp => t("名字像临时文件的"),
            Material::AppData => t("软件自己的数据"),
            Material::GameData => t("游戏自己的数据"),
            Material::Chat => t("聊天数据"),
            Material::Cache => t("缓存的数据"),
            Material::System => t("系统的数据"),
            Material::Unknown => t("认不出扩展名的"),
            Material::NoExtension => t("没有扩展名的"),
        }
    }
}

/// Several materials.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Set(pub u64);

impl Set {
    pub const fn of(all: &[Material]) -> Set {
        let mut bits = 0u64;
        let mut i = 0;
        while i < all.len() {
            bits |= 1 << all[i] as u8;
            i += 1;
        }
        Set(bits)
    }
    pub const fn has(self, m: Material) -> bool {
        self.0 >> m as u8 & 1 == 1
    }
}

/// What files are only by where they lie.
pub const BY_PLACE: Set = Set::of(&[
    Material::AppData,
    Material::GameData,
    Material::Chat,
    Material::Cache,
    Material::System,
]);

const MIB: i64 = 1 << 20;

/// How the files of one extension are told.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum How {
    Is(Material),
    /// smaller than this: the first; else the second
    Size(i64, Material, Material),
    /// source code or a recording ([`looks_like_stream`]: the size of a packet)
    Stream(i64),
    /// `.bin`: model weights by the names libraries give them
    Bin,
    /// `.exe`: an installer by its name
    Exe,
    /// `.obj`: a 3D model beside others of its kind, else a compiler's
    Obj,
    /// none, or the program's own: training records and the like are known by their names
    Bare,
}

/// Extensions the class tree doesn't have, or doesn't tell as finely.
const MORE: &[(Material, &str)] = &[
    (Material::Weights, "ort caffemodel t7 mnn llamafile pte"),
    (Material::Dataset, "tfrecords hdf beton lmdb"),
    (
        Material::Science,
        "nc4 cdf grib2 grb2 sas7bdat jld2 vtk vtu cgns sgy segy tdms xtc trr dcd",
    ),
    (Material::RawPhoto, "crw gpr"),
    (Material::Audio, "eac3 mod ncm"),
    (
        Material::AudioProject,
        "als flp cpr logicx ptx ptf rpp band aup aup3 sesx nki nkx nkc ncw sf2 sfz",
    ),
    (Material::Design, "sai2 afdesign ai eps cdr pur"),
    (Material::Source, "m pl fs f03 uproject uplugin"),
    (Material::Build, "map nib lastbuildstate"),
    (Material::Package, "snupkg aar conda"),
    (Material::Program, "nls xbf pri"),
    (Material::Installer, "pkg dmg"),
    (Material::VmDisk, "sparseimage"),
    (Material::Database, "sst wt sqlite-wal sqlite-shm"),
    (Material::Log, "evt trace journal elog"),
    (Material::Document, "tex"),
    (Material::Ebook, "cb7"),
    (Material::Mail, "msf"),
    (
        Material::Map,
        "osm mbtiles pmtiles shp gpkg geojson kml kmz gpx las laz e57 mwm obf ecw hgt",
    ),
    (
        Material::Medical,
        "dcm dicom nii mha mhd nrrd svs ndpi mrxs czi lif nd2 oib oif",
    ),
    (
        Material::Genome,
        "fastq fq bam cram vcf bcf fa fasta gff gtf bigwig pod5 fast5 2bit h5ad loom sra",
    ),
];

/// What the files of a row of the class tree are.
fn of_row(top: &str, id: &str) -> Material {
    match (top, id) {
        ("video", _) => Material::Video,
        ("image", "canon" | "nikon" | "sony" | "other-raw") => Material::RawPhoto,
        ("image", "photoshop" | "other-design") => Material::Design,
        ("image", _) => Material::Picture,
        ("audio", _) => Material::Audio,
        ("archive", "disc" | "system-image") => Material::DiskImage,
        ("archive", "disk" | "memory") => Material::VmDisk,
        ("archive", _) => Material::Archive,
        ("exec", "windows" | "mobile" | "linux") => Material::Installer,
        ("exec", "java-browser") => Material::Package,
        ("exec", "shell" | "powershell" | "batch") => Material::Source,
        ("exec", "log") => Material::Log,
        ("exec", "dump") => Material::Dump,
        ("exec", "ini") => Material::Text,
        ("exec", _) => Material::Program,
        ("doc", "ebook") => Material::Ebook,
        ("doc", "txt" | "markup") => Material::Text,
        ("doc", "mailbox" | "message") => Material::Mail,
        ("doc", _) => Material::Document,
        ("code", "native" | "symbols" | "bytecode" | "intermediate") => Material::Build,
        ("code", "package-file") => Material::Package,
        ("code", _) => Material::Source,
        ("data", "weights") => Material::Weights,
        ("data", "metrics") => Material::TrainLog,
        ("data", "sqlite" | "server" | "app-database") => Material::Database,
        ("data", "sql") => Material::Source,
        ("data", "astronomy") => Material::Astro,
        ("data", "science") => Material::Science,
        ("data", _) => Material::Dataset,
        ("other", "packed") => Material::GameAsset,
        ("other", "model3d") => Material::Model3d,
        ("other", "project") => Material::VideoProject,
        ("other", "rom") => Material::Rom,
        ("other", "config") => Material::Text,
        ("other", "backup") => Material::Backup,
        ("other", "temporary") => Material::Temp,
        ("other", "font") => Material::Font,
        _ => Material::Unknown,
    }
}

/// Extensions with a rule of their own.
const TOLD: &[(&str, How)] = &[
    ("", How::Bare),
    ("ts", How::Stream(188)),
    ("mts", How::Stream(192)),
    ("bin", How::Bin),
    ("exe", How::Exe),
    ("obj", How::Obj),
    // a watch's record of a run is a `.fit` too, of some 100 KB; so is a serialised Java object `.ser`
    ("fit", How::Size(MIB, Material::Unknown, Material::Astro)),
    ("ser", How::Size(MIB, Material::Unknown, Material::Astro)),
    // a Python path file, a Portuguese text
    (
        "pt",
        How::Size(MIB / 4, Material::Unknown, Material::Weights),
    ),
    (
        "pth",
        How::Size(MIB / 4, Material::Unknown, Material::Weights),
    ),
    ("raw", How::Size(MIB, Material::Unknown, Material::RawPhoto)),
    // VHDL
    (
        "vhd",
        How::Size(2 * MIB, Material::Source, Material::VmDisk),
    ),
    ("csv", How::Size(MIB, Material::Document, Material::Dataset)),
    ("tsv", How::Size(MIB, Material::Document, Material::Dataset)),
    (
        "json",
        How::Size(16 * MIB, Material::Text, Material::Dataset),
    ),
    (
        "sql",
        How::Size(16 * MIB, Material::Source, Material::Database),
    ),
];

/// How the files of each extension of a store's table are told.
pub fn by_extension<S: AsRef<str>>(table: &[S]) -> Vec<How> {
    let mut known = std::collections::HashMap::new();
    for (m, all) in MORE {
        for ext in all.split_whitespace() {
            known.insert(ext, How::Is(*m));
        }
    }
    known.extend(TOLD.iter().copied());
    table
        .iter()
        .map(|e| {
            let ext = e.as_ref().to_ascii_lowercase();
            known.get(ext.as_str()).copied().unwrap_or_else(|| {
                let (top, id) = classtree::row(classtree::base_of_ext(&ext));
                How::Is(of_row(top, id))
            })
        })
        .collect()
}

fn starts(name: &[u8], with: &str) -> bool {
    name.len() >= with.len() && name[..with.len()].eq_ignore_ascii_case(with.as_bytes())
}

fn contains(name: &[u8], what: &str) -> bool {
    name.windows(what.len())
        .any(|w| w.eq_ignore_ascii_case(what.as_bytes()))
}

impl How {
    /// What a file of this size and name is. [`How::Obj`] counts as a compiler's here.
    #[inline]
    pub fn tell(self, size: i64, name: &[u8]) -> Material {
        match self {
            How::Is(m) => m,
            How::Size(at, small, large) => {
                if size < at {
                    small
                } else {
                    large
                }
            }
            How::Stream(packet) => {
                if looks_like_stream(size, packet) {
                    Material::Video
                } else {
                    Material::Source
                }
            }
            How::Bin => {
                let named = [
                    "pytorch_model",
                    "model",
                    "ggml-",
                    "diffusion_pytorch_model",
                    "adapter_model",
                    "consolidated",
                ];
                if size >= MIB && named.iter().any(|n| starts(name, n)) {
                    Material::Weights
                } else if optimizer(name) {
                    Material::Checkpoint
                } else {
                    Material::Unknown
                }
            }
            How::Exe => {
                if size >= 4 * MIB && (contains(name, "setup") || contains(name, "install")) {
                    Material::Installer
                } else {
                    Material::Program
                }
            }
            How::Obj => Material::Build,
            How::Bare => Material::NoExtension,
        }
    }
}

/// A file a training run saves only to go on from it: the state of the optimizer and the like.
pub fn optimizer(name: &[u8]) -> bool {
    [
        "optimizer",
        "optim_",
        "scheduler",
        "rng_state",
        "training_args",
        "trainer_state",
        "scaler.pt",
        "model_optim_rng",
        "zero_pp_rank",
        "bf16_zero_pp_rank",
    ]
    .iter()
    .any(|n| starts(name, n))
}

/// The folder where version control keeps a project's past: `.git`, also of a bare repository.
pub fn history(name: &[u8]) -> bool {
    [".git", ".svn", ".hg", ".jj"]
        .iter()
        .any(|n| name.eq_ignore_ascii_case(n.as_bytes()))
        || name.len() > 4 && name[name.len() - 4..].eq_ignore_ascii_case(b".git")
}

/// A TensorBoard record.
pub fn tensorboard(name: &[u8]) -> bool {
    starts(name, "events.out.tfevents.")
}

/// Who gave a picture its name.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Named {
    /// a camera or a phone: `IMG_1234`, `DSC01234` …
    Camera,
    /// by the second it was taken in: `20190101_123456`; some phones do, and so does every program
    /// that keeps pictures of a screen
    Time,
    Other,
}

pub fn named(name: &[u8]) -> Named {
    // no camera writes these
    if [".png", ".webp", ".gif", ".bmp"]
        .iter()
        .any(|e| name.len() > 4 && name[name.len() - e.len()..].eq_ignore_ascii_case(e.as_bytes()))
    {
        return Named::Other;
    }
    let digits = |s: &[u8]| s.iter().take_while(|c| c.is_ascii_digit()).count();
    const MAKERS: &[(&str, usize)] = &[
        ("IMG_E", 4),
        ("IMG_", 4),
        ("IMG-", 8),
        ("IMG", 8),
        ("_DSC", 4),
        ("DSC_", 4),
        ("DSCF", 4),
        ("DSCN", 4),
        ("DSC", 5),
        ("_MG_", 4),
        ("PXL_", 8),
        ("MVIMG_", 8),
        ("VID_", 8),
        ("VID-", 8),
        ("MOV_", 4),
        ("MVI_", 4),
        ("GOPR", 4),
        ("DJI_", 4),
        ("SAM_", 4),
        ("CIMG", 4),
        ("P10", 5),
        ("WP_", 8),
    ];
    if MAKERS
        .iter()
        .any(|(m, n)| starts(name, m) && digits(&name[m.len()..]) >= *n)
    {
        return Named::Camera;
    }
    // a date and a time: 20190101_123456, 2019-01-01 12.34.56
    let d: Vec<u8> = name
        .iter()
        .take(19)
        .filter(|c| c.is_ascii_digit())
        .copied()
        .collect();
    let plain = name
        .iter()
        .take(15)
        .all(|c| c.is_ascii_digit() || b"-_ .".contains(c));
    if d.len() >= 14 && plain && date(&d[..8]) {
        Named::Time
    } else {
        Named::Other
    }
}

/// Eight digits that are a day from 1990 to 2099.
fn date(d: &[u8]) -> bool {
    let n = |a: usize, b: usize| {
        d[a..b]
            .iter()
            .fold(0u32, |n, c| n * 10 + u32::from(c - b'0'))
    };
    (1990..2100).contains(&n(0, 4)) && (1..=12).contains(&n(4, 6)) && (1..=31).contains(&n(6, 8))
}

/// Whether a folder is named by a date: `2019-05`, `2019_05_12`, `20190512`, `2019` …, also with
/// more after it.
pub fn dated(name: &[u8]) -> bool {
    let mut d = Vec::with_capacity(8);
    let mut used = 0;
    for &c in name {
        if c.is_ascii_digit() && d.len() < 8 {
            d.push(c);
        } else if d.is_empty() || d.len() == 8 || !b"-_. ".contains(&c) {
            break;
        }
        used += 1;
    }
    let ends = name.get(used).is_none_or(|c| !c.is_ascii_alphanumeric());
    let n = |s: &[u8]| s.iter().fold(0u32, |n, c| n * 10 + u32::from(c - b'0'));
    ends && match d.len() {
        4 => name.len() == 4 && (1990..2100).contains(&n(&d)),
        6 => (1990..2100).contains(&n(&d[..4])) && (1..=12).contains(&n(&d[4..])),
        8 => date(&d),
        _ => false,
    }
}

/// Whether a run's step stands in the name (without its extension): `checkpoint-1000`,
/// `epoch=3-step=900`, `step_5000`, `global_step120`, `iter_0001000` …
pub fn numbered_step(name: &[u8]) -> bool {
    const WORDS: &[&str] = &[
        "checkpoint",
        "ckpt",
        "global_step",
        "step",
        "epoch",
        "iteration",
        "iter",
    ];
    let mut from = 0;
    while from < name.len() {
        let rest = &name[from..];
        // at the beginning of a word
        if from == 0 || !name[from - 1].is_ascii_alphabetic() {
            for w in WORDS {
                if starts(rest, w) {
                    let after = &rest[w.len()..];
                    let after = match after.first() {
                        Some(b'-' | b'_' | b'=' | b' ' | b'.') => &after[1..],
                        _ => after,
                    };
                    if after.first().is_some_and(u8::is_ascii_digit) {
                        return true;
                    }
                }
            }
        }
        from += 1;
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_extension_is_told_once() {
        let mut seen = std::collections::HashMap::new();
        for (m, all) in MORE {
            for e in all.split_whitespace() {
                assert_eq!(e, e.to_lowercase());
                assert_eq!(seen.insert(e, *m), None, "{e} twice");
                // only what the class tree says otherwise, or doesn't say
                let (top, id) = classtree::row(classtree::base_of_ext(e));
                assert_ne!(of_row(top, id), *m, "{e} is known by {top}/{id}");
            }
        }
        for (e, _) in TOLD {
            assert!(!seen.contains_key(e), "{e} twice");
        }
    }

    /// Every row of the class tree that extensions lead to is something.
    #[test]
    fn the_rows_of_the_class_tree() {
        let is = |e: &str| by_extension(&[e])[0];
        for (ext, want) in [
            ("safetensors", Material::Weights),
            ("nef", Material::RawPhoto),
            ("psd", Material::Design),
            ("svg", Material::Picture),
            ("ai", Material::Design),
            ("vhdx", Material::VmDisk),
            ("iso", Material::DiskImage),
            ("rs", Material::Source),
            ("rlib", Material::Build),
            ("whl", Material::Package),
            ("sqlite", Material::Database),
            ("fits", Material::Astro),
            ("dcm", Material::Medical),
            ("fbx", Material::Model3d),
            ("tmp", Material::Temp),
            ("qzx", Material::Unknown),
        ] {
            assert_eq!(is(ext), How::Is(want), "{ext}");
        }
    }

    #[test]
    fn shared_extensions() {
        let table = ["", "TS", "fit", "vhd", "bin", "exe", "json", "xyz"];
        let how = by_extension(&table);
        let tell = |i: usize, size: i64, name: &str| how[i].tell(size, name.as_bytes());
        assert_eq!(tell(0, 9, "LICENSE"), Material::NoExtension);
        assert_eq!(tell(1, 5000, "app.TS"), Material::Source);
        assert_eq!(tell(1, 188 * 100_000, "a.TS"), Material::Video);
        assert_eq!(tell(2, 90_000, "run.fit"), Material::Unknown);
        assert_eq!(tell(2, 50 * MIB, "M31_001.fit"), Material::Astro);
        assert_eq!(tell(3, 9_000, "alu.vhd"), Material::Source);
        assert_eq!(tell(3, 90 * MIB, "disk.vhd"), Material::VmDisk);
        assert_eq!(
            tell(4, 90 * MIB, "pytorch_model-00001.bin"),
            Material::Weights
        );
        assert_eq!(tell(4, 90 * MIB, "optimizer.bin"), Material::Checkpoint);
        assert_eq!(tell(4, 90 * MIB, "firmware.bin"), Material::Unknown);
        assert_eq!(tell(5, 90 * MIB, "ToolSetup-x64.exe"), Material::Installer);
        assert_eq!(tell(5, 90 * MIB, "tool.exe"), Material::Program);
        assert_eq!(tell(6, 900, "a.json"), Material::Text);
        assert_eq!(tell(6, 90 * MIB, "a.json"), Material::Dataset);
        assert_eq!(tell(7, 900, "a.xyz"), Material::Unknown);
    }

    #[test]
    fn names() {
        let is = |all: &[&str], want: Named| {
            for n in all {
                assert_eq!(named(n.as_bytes()), want, "{n}");
            }
        };
        is(
            &[
                "IMG_1234.jpg",
                "DSC01234.ARW",
                "_DSC1234.NEF",
                "PXL_20230101_1.jpg",
                "P1010001.RW2",
                "IMG-20190101-WA0001.jpg",
            ],
            Named::Camera,
        );
        is(
            &["20190101_123456.jpg", "2019-01-01 12.34.56.jpg"],
            Named::Time,
        );
        is(
            &[
                "00001234.jpg",
                "cat.1234.jpg",
                "banner.png",
                "Screenshot_2023.png",
                "img_a.jpg",
                "12345678901234.jpg",
                "图片1.jpg",
                "20190101_123456.png",
                "IMG_1234.png",
            ],
            Named::Other,
        );
        for n in [
            "checkpoint-1000",
            "step_500",
            "epoch=3-step=900.ckpt",
            "global_step120",
            "iter_0001000",
            "model_epoch12.pt",
            "ckpt5",
        ] {
            assert!(numbered_step(n.as_bytes()), "{n}");
        }
        for n in [
            "steps",
            "footstep12",
            "checkpoint",
            "model-7b",
            "episode-12",
            "literate9",
        ] {
            assert!(!numbered_step(n.as_bytes()), "{n}");
        }
        for n in [
            "2019",
            "2019-05",
            "2019_05_12",
            "20190512",
            "2019-05-12 Paris",
            "2019-05-12_trip",
        ] {
            assert!(dated(n.as_bytes()), "{n}");
        }
        for n in [
            "2019x",
            "1234",
            "20195",
            "20191312",
            "v2019",
            "",
            "2019 taxes",
        ] {
            assert!(!dated(n.as_bytes()), "{n}");
        }
    }
}
