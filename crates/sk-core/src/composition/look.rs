//! What a folder looks like, from what is in it: one of a fixed set of kinds, how sure that is, and
//! what it was seen by. Never whether anything may be deleted: names and extensions are whatever
//! somebody made them, and that a folder holds "temporary files" doesn't make them worthless.

use super::marks::Mark;
use super::material::{MATERIALS, Material, Set, fixed};
use super::profile::{Profiles, Tally};
use crate::i18n::t;
use crate::tr;

fixed! {
    /// What a folder looks like.
    Kind {
        TrainingProject = "training_project",
        /// what one or more runs saved, without a sign of the runs themselves
        Checkpoints = "training_checkpoints",
        Models = "models",
        /// data somebody made to learn from or to test with
        Dataset = "dataset",
        /// files of data, whatever for
        DataFiles = "data_files",
        Photos = "photos",
        Astronomy = "astronomy",
        Pictures = "pictures",
        Videos = "videos",
        VideoProject = "video_project",
        Audio = "audio",
        AudioProject = "audio_project",
        Design = "design_files",
        Models3d = "models_3d",
        SourceProject = "source_project",
        SourceFiles = "source_files",
        History = "version_history",
        BuildOutput = "build_output",
        PythonEnv = "python_environment",
        Packages = "code_packages",
        Game = "game",
        GameFiles = "game_assets",
        Roms = "game_images",
        Software = "software",
        Installers = "installers",
        VirtualMachine = "virtual_machine",
        VirtualDisks = "virtual_disks",
        DiskImages = "disk_images",
        Archives = "archives",
        Backups = "backups",
        Databases = "databases",
        Logs = "logs",
        Documents = "documents",
        Ebooks = "ebooks",
        TextFiles = "text_files",
        Fonts = "fonts",
        Mail = "mail",
        Maps = "map_data",
        Medical = "medical_images",
        Genome = "genome_data",
        Science = "scientific_data",
        /// somebody's home folder: a bit of everything
        Home = "home_folder",
        /// files named like temporary ones
        Temporary = "temporary_files",
        /// by where it lies: what a program, a chat, a cache or the system keeps in its own way
        AppData = "app_data",
        Chat = "chat_data",
        Cache = "cache_data",
        System = "system_data",
        /// several of these, none most of it
        Mixed = "mixed",
        /// mostly files whose extension says nothing
        Unrecognised = "unrecognised_files",
        /// every file in it is counted elsewhere (a hard link)
        Linked = "linked_files",
        Empty = "empty",
    }
}

impl Kind {
    pub fn label(self) -> &'static str {
        match self {
            Kind::TrainingProject => t("模型训练"),
            Kind::Checkpoints => t("训练检查点"),
            Kind::Models => t("模型文件"),
            Kind::Dataset => t("数据集"),
            Kind::DataFiles => t("数据文件"),
            Kind::Photos => t("照片"),
            Kind::Astronomy => t("天文图像"),
            Kind::Pictures => t("图片"),
            Kind::Videos => t("视频"),
            Kind::VideoProject => t("剪辑工程"),
            Kind::Audio => t("音频"),
            Kind::AudioProject => t("音乐工程"),
            Kind::Design => t("设计稿"),
            Kind::Models3d => t("三维模型和图纸"),
            Kind::SourceProject => t("源码项目"),
            Kind::SourceFiles => t("源代码"),
            Kind::History => t("版本历史（Git 等）"),
            Kind::BuildOutput => t("编译产物"),
            Kind::PythonEnv => t("Python 环境"),
            Kind::Packages => t("开发包"),
            Kind::Game => t("游戏"),
            Kind::GameFiles => t("打包资源（多见于游戏）"),
            Kind::Roms => t("游戏镜像"),
            Kind::Software => t("软件"),
            Kind::Installers => t("安装包"),
            Kind::VirtualMachine => t("虚拟机"),
            Kind::VirtualDisks => t("虚拟磁盘"),
            Kind::DiskImages => t("光盘和系统镜像"),
            Kind::Archives => t("压缩包"),
            Kind::Backups => t("备份文件"),
            Kind::Databases => t("数据库"),
            Kind::Logs => t("日志和崩溃转储"),
            Kind::Documents => t("文档"),
            Kind::Ebooks => t("电子书"),
            Kind::TextFiles => t("文本和配置"),
            Kind::Fonts => t("字体"),
            Kind::Mail => t("邮件"),
            Kind::Maps => t("地图数据"),
            Kind::Medical => t("医学影像"),
            Kind::Genome => t("基因数据"),
            Kind::Science => t("科学数据"),
            Kind::Home => t("用户的家目录"),
            Kind::Temporary => t("名字像临时文件的"),
            Kind::AppData => t("软件自己的数据"),
            Kind::Chat => t("聊天数据"),
            Kind::Cache => t("缓存的数据"),
            Kind::System => t("系统的数据"),
            Kind::Mixed => t("几类混在一起"),
            Kind::Unrecognised => t("多数文件认不出类型"),
            Kind::Linked => t("都是别处文件的硬链接"),
            Kind::Empty => t("空文件夹"),
        }
    }

    /// One thing of which a folder may hold several, side by side.
    fn countable(self) -> bool {
        matches!(
            self,
            Kind::TrainingProject
                | Kind::SourceProject
                | Kind::VideoProject
                | Kind::AudioProject
                | Kind::Game
                | Kind::VirtualMachine
                | Kind::PythonEnv
        )
    }
}

/// How sure.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Sure {
    Medium,
    High,
}

impl Sure {
    pub fn as_str(self) -> &'static str {
        match self {
            Sure::Medium => "medium",
            Sure::High => "high",
        }
    }
    pub fn label(self) -> &'static str {
        match self {
            Sure::Medium => t("把握中等"),
            Sure::High => t("把握高"),
        }
    }
}

fixed! {
    /// What something was seen by.
    Why {
        /// `material` takes `value` percent
        Share = "share",
        NumberedCheckpoints = "numbered_checkpoints",
        TrainingState = "training_state",
        TrainingLogs = "training_logs",
        ModelConfig = "model_config",
        DatasetSplits = "dataset_splits",
        DatasetInfo = "dataset_info",
        /// `value` percent of the pictures have a name a camera gives
        CameraNames = "camera_names",
        DatedFolders = "dated_folders",
        PhotoCatalog = "photo_catalog",
        CameraCard = "camera_card",
        AstronomyFrames = "astronomy_frames",
        ManySmallPictures = "many_small_pictures",
        ProjectFile = "project_file",
        Git = "git",
        EngineProject = "game_engine_project",
        GameRuntime = "game_runtime",
        GameManifest = "game_manifest",
        VmConfig = "vm_config",
        Uninstaller = "uninstaller",
        PythonEnv = "python_environment",
        VideoDisc = "video_disc",
        HomeFolders = "home_folders",
        /// `value` folders in it are made alike
        AlikeFolders = "alike_folders",
        /// `value` folders in it each look like this
        SeveralInside = "several_inside",
        /// one folder in it that looks like this takes `value` percent
        OneFolder = "one_folder",
        /// one file takes `value` percent
        OneLargeFile = "one_large_file",
    }
}

/// A reason, in fixed words and numbers only: no name of a file, no text of one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Reason {
    pub why: Why,
    pub material: Option<Material>,
    pub value: i64,
}

impl Reason {
    fn of(why: Why, value: i64) -> Reason {
        Reason {
            why,
            material: None,
            value,
        }
    }

    /// In the interface language.
    pub fn text(&self) -> String {
        let n = self.value;
        match self.why {
            Why::Share => tr!(
                "{what}占 {n}%",
                what = self.material.map_or("", Material::label),
                n = n
            ),
            Why::NumberedCheckpoints => tr!("有 {n} 份按步数编号的检查点", n = n),
            Why::TrainingState => t("有训练中途保存的状态").into(),
            Why::TrainingLogs => t("有训练记录").into(),
            Why::ModelConfig => t("有模型的配置文件").into(),
            Why::DatasetSplits => t("分成训练集和验证集").into(),
            Why::DatasetInfo => t("有数据集的说明文件").into(),
            Why::CameraNames => tr!("看过名字的图片里 {n}% 是相机起的名", n = n),
            Why::DatedFolders => tr!("有 {n} 个按日期起名的文件夹", n = n),
            Why::PhotoCatalog => t("有照片软件的目录库").into(),
            Why::CameraCard => t("有相机存储卡的文件夹").into(),
            Why::AstronomyFrames => t("亮场、暗场、平场分开放").into(),
            Why::ManySmallPictures => t("大量不大的图片").into(),
            Why::ProjectFile => t("有项目文件").into(),
            Why::Git => t("有 Git 仓库").into(),
            Why::EngineProject => t("有游戏引擎的项目文件").into(),
            Why::GameRuntime => t("有游戏才带的运行库").into(),
            Why::GameManifest => tr!("有 {n} 份游戏商店的安装记录", n = n),
            Why::VmConfig => t("有虚拟机的配置文件").into(),
            Why::Uninstaller => t("有卸载程序").into(),
            Why::PythonEnv => t("有 Python 环境的记号").into(),
            Why::HomeFolders => t("有家目录的几个标准文件夹").into(),
            Why::VideoDisc => t("是影碟的文件夹结构").into(),
            Why::AlikeFolders => tr!("有 {n} 个文件夹里面的样子相同", n = n),
            Why::SeveralInside => tr!("里面有 {n} 个这样的文件夹", n = n),
            Why::OneFolder => tr!("里面一个这样的文件夹占了 {n}%", n = n),
            Why::OneLargeFile => tr!("一个文件就占了 {n}%", n = n),
        }
    }
}

/// One material in a folder.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Part {
    pub material: Material,
    pub files: u32,
    /// allocated bytes
    pub bytes: i64,
    /// 0 to 1
    pub share: f64,
    /// what most of these files are in the class tree (`Look::tree`), by its third level
    pub detail: Option<u8>,
}

/// What a folder looks like.
#[derive(Clone, Debug, PartialEq)]
pub struct Look {
    pub kind: Kind,
    /// None: `kind` only says that nothing in particular was seen
    pub sure: Option<Sure>,
    /// the folder looks like this as well
    pub also: Option<Kind>,
    /// it holds so many of them side by side (1: is one)
    pub count: u32,
    pub why: Vec<Reason>,
    /// the largest materials, of one percent or more
    pub parts: Vec<Part>,
    /// allocated bytes, and files, of all
    pub bytes: i64,
    pub files: u32,
    /// the extensions most of what isn't told has: names of files, for the interface only
    pub untold: Vec<Box<str>>,
    /// the version of the class tree the parts' `detail`s are of; 0: they weren't asked for
    pub tree: u64,
}

const PARTS: usize = 8;

const MODEL: Set = Set::of(&[Material::Weights, Material::Checkpoint]);
const TRAINING: Set = Set::of(&[Material::Weights, Material::Checkpoint, Material::TrainLog]);
const IN_TRAINING: Set = Set::of(&[
    Material::Weights,
    Material::Checkpoint,
    Material::TrainLog,
    Material::Dataset,
    Material::Science,
    Material::Source,
    Material::History,
    Material::Text,
    Material::Log,
]);
const DATA: Set = Set::of(&[Material::Dataset, Material::Science]);
const PHOTO: Set = Set::of(&[Material::RawPhoto, Material::Picture]);
const SHOTS: Set = Set::of(&[Material::RawPhoto, Material::Picture, Material::Video]);
const FOOTAGE: Set = Set::of(&[
    Material::VideoProject,
    Material::Video,
    Material::Audio,
    Material::Picture,
    Material::RawPhoto,
]);
const STUDIO: Set = Set::of(&[Material::AudioProject, Material::Audio]);
const IN_GAME: Set = Set::of(&[
    Material::GameAsset,
    Material::GameData,
    Material::Program,
    Material::Audio,
    Material::Video,
    Material::Picture,
    Material::Unknown,
    Material::NoExtension,
    Material::Text,
    Material::Dataset,
]);
const CODE: Set = Set::of(&[
    Material::Source,
    Material::History,
    Material::Text,
    Material::Build,
    Material::Package,
]);
const UNTOLD: Set = Set::of(&[Material::Unknown, Material::NoExtension]);

const fn one(m: Material) -> Set {
    Set::of(&[m])
}

/// What a folder full of one material is.
const PLAIN: &[(Kind, Set)] = &[
    (Kind::Models, one(Material::Weights)),
    (Kind::Checkpoints, one(Material::Checkpoint)),
    (Kind::DataFiles, one(Material::Dataset)),
    (Kind::Science, one(Material::Science)),
    (Kind::Astronomy, one(Material::Astro)),
    (Kind::Pictures, PHOTO),
    (Kind::Videos, one(Material::Video)),
    (Kind::Audio, one(Material::Audio)),
    (Kind::Design, one(Material::Design)),
    (Kind::Models3d, one(Material::Model3d)),
    (Kind::SourceFiles, one(Material::Source)),
    (Kind::History, one(Material::History)),
    (Kind::BuildOutput, one(Material::Build)),
    (Kind::Packages, one(Material::Package)),
    (Kind::Software, one(Material::Program)),
    (Kind::Installers, one(Material::Installer)),
    (
        Kind::GameFiles,
        Set::of(&[Material::GameAsset, Material::GameData]),
    ),
    (Kind::Roms, one(Material::Rom)),
    (Kind::VirtualDisks, one(Material::VmDisk)),
    (Kind::DiskImages, one(Material::DiskImage)),
    (Kind::Archives, one(Material::Archive)),
    (Kind::Backups, one(Material::Backup)),
    (Kind::Databases, one(Material::Database)),
    (Kind::Logs, Set::of(&[Material::Log, Material::Dump])),
    (Kind::Documents, one(Material::Document)),
    (Kind::Ebooks, one(Material::Ebook)),
    (Kind::TextFiles, one(Material::Text)),
    (Kind::Fonts, one(Material::Font)),
    (Kind::Mail, one(Material::Mail)),
    (Kind::Maps, one(Material::Map)),
    (Kind::Medical, one(Material::Medical)),
    (Kind::Genome, one(Material::Genome)),
    (Kind::Temporary, one(Material::Temp)),
    (Kind::AppData, one(Material::AppData)),
    (Kind::Chat, one(Material::Chat)),
    (Kind::Cache, one(Material::Cache)),
    (Kind::System, one(Material::System)),
    (Kind::Unrecognised, UNTOLD),
];

/// Most of a folder: what it is said to be made of.
pub const MOST: f64 = 0.6;
/// Nearly all of it.
pub const NEARLY_ALL: f64 = 0.85;

fn percent(share: f64) -> i64 {
    // 99.6 % is not all of it, and 0.4 % not nothing
    ((share * 100.0).round() as i64)
        .clamp(i64::from(share > 0.0), if share < 1.0 { 99 } else { 100 })
}

struct Found {
    kind: Kind,
    sure: Sure,
    why: Vec<Reason>,
}

impl Tally {
    fn part(&self, m: Material) -> Part {
        Part {
            material: m,
            files: self.files[m as usize],
            bytes: self.bytes[m as usize],
            share: self.share(one(m)),
            detail: None,
        }
    }

    /// The materials in it, largest first.
    pub fn parts(&self) -> Vec<Part> {
        let mut all: Vec<Part> = Material::ALL
            .iter()
            .filter(|&&m| self.files[m as usize] > 0)
            .map(|&m| self.part(m))
            .collect();
        let weight = self.weight();
        all.sort_by(|a, b| {
            let by = |p: &Part| (weight[p.material as usize], p.files);
            by(b).cmp(&by(a)).then(a.material.cmp(&b.material))
        });
        all
    }

    /// Reasons that the largest of `of` take their share.
    fn shares(&self, of: Set) -> Vec<Reason> {
        self.parts()
            .iter()
            .filter(|p| of.has(p.material) && p.share >= 0.05)
            .take(2)
            .map(|p| Reason {
                why: Why::Share,
                material: Some(p.material),
                value: percent(p.share),
            })
            .collect()
    }

    /// What more than its extensions speaks for, the more particular first.
    fn particular(&self) -> Vec<Found> {
        let mut out: Vec<Found> = Vec::new();
        let mut found = |kind, sure, of: Set, why: Vec<Reason>| {
            let mut all = self.shares(of);
            all.extend(why);
            out.push(Found {
                kind,
                sure,
                why: all,
            });
        };
        let files = |m: Material| self.files[m as usize];
        let mark = |m: Mark, why: Why| {
            (self.marked(m) > 0).then(|| Reason::of(why, i64::from(self.marked(m))))
        };
        let direct = |m: Mark, why: Why| self.has(m, 0).then(|| Reason::of(why, 1));

        if self.has(Mark::Home, 0) {
            // whatever lies about in it
            let why = vec![Reason::of(Why::HomeFolders, 1)];
            found(Kind::Home, Sure::High, Set(0), why);
            return out;
        }

        // a training run: weights, and signs not far below that they were made here
        // (a disk has everything somewhere: a sign deep down says nothing of the whole)
        let near = |m: Mark, why: Why| mark(m, why).filter(|_| self.has(m, 3));
        let steps = near(Mark::Step, Why::NumberedCheckpoints).filter(|r| r.value >= 2);
        let logs = near(Mark::TrainLog, Why::TrainingLogs);
        // the state of an optimizer alone is one checkpoint, not a run
        let run = steps.is_some() || logs.is_some();
        let state = near(Mark::TrainState, Why::TrainingState);
        let signs: Vec<Reason> = [steps, state, logs].into_iter().flatten().collect();
        if run && self.share(TRAINING) >= 0.3 && self.share(IN_TRAINING) >= MOST {
            let sure = if signs.len() >= 2 {
                Sure::High
            } else {
                Sure::Medium
            };
            found(Kind::TrainingProject, sure, TRAINING, signs);
        }

        if self.has(Mark::PythonEnv, 0) {
            let why = vec![Reason::of(Why::PythonEnv, 1)];
            found(Kind::PythonEnv, Sure::High, Set(0), why);
        }

        let project: Vec<Reason> = [
            direct(Mark::EngineProject, Why::EngineProject),
            direct(Mark::Project, Why::ProjectFile),
            direct(Mark::Git, Why::Git),
        ]
        .into_iter()
        .flatten()
        .collect();

        // a game: what only games bring along, near the top, or a shop's records
        if project.is_empty() && self.share(IN_GAME) >= MOST {
            let installed = self.marked(Mark::GameManifest);
            if self.has(Mark::GameRuntime, 0) && files(Material::Program) > 0 {
                let why = vec![Reason::of(Why::GameRuntime, 1)];
                found(Kind::Game, Sure::High, IN_GAME, why);
            } else if self.has(Mark::GameManifest, 0) && files(Material::Program) > 0 {
                let why = vec![Reason::of(Why::GameManifest, i64::from(installed))];
                found(Kind::Game, Sure::High, IN_GAME, why);
            } else if self.share(one(Material::GameAsset)) >= 0.5 && files(Material::Program) > 0 {
                let why = near(Mark::GameRuntime, Why::GameRuntime);
                let sure = if why.is_some() {
                    Sure::High
                } else {
                    Sure::Medium
                };
                found(Kind::Game, sure, IN_GAME, why.into_iter().collect());
            }
        }

        let disks = one(Material::VmDisk);
        if self.share(disks) >= MOST && self.has(Mark::VmConfig, 1) {
            let why = vec![Reason::of(Why::VmConfig, 1)];
            found(Kind::VirtualMachine, Sure::High, disks, why);
        }

        if files(Material::VideoProject) > 0 && self.share(FOOTAGE) >= MOST {
            found(Kind::VideoProject, Sure::Medium, FOOTAGE, vec![]);
        }
        if files(Material::AudioProject) > 0 && self.share(STUDIO) >= MOST {
            found(Kind::AudioProject, Sure::Medium, STUDIO, vec![]);
        }

        // the night sky: large images of a format hardly anything else uses
        let sky = one(Material::Astro);
        let frames = near(Mark::AstroFrames, Why::AstronomyFrames);
        if files(Material::Astro) >= 5 && self.share(sky) >= 0.3 {
            let sure = if self.share(sky) >= MOST || frames.is_some() {
                Sure::High
            } else {
                Sure::Medium
            };
            found(Kind::Astronomy, sure, sky, frames.into_iter().collect());
        } else if frames.is_some() && self.share(PHOTO) >= MOST {
            // raw files of a camera at the telescope
            let why = frames.into_iter().collect();
            found(Kind::Astronomy, Sure::Medium, PHOTO, why);
        }

        // photos: not every picture is one
        let of_looked = |n: u32| {
            if self.looked >= 10 {
                f64::from(n) / f64::from(self.looked)
            } else {
                0.0
            }
        };
        let named = of_looked(self.camera);
        // a program's pictures of a screen are named by the second as well, but they are small
        let pictures = i64::from(files(Material::Picture));
        let size = self.sizes[Material::Picture as usize] / pictures.max(1);
        let timed = if size >= 400 << 10 {
            of_looked(self.camera + self.timed)
        } else {
            named
        };
        let raw = files(Material::RawPhoto);
        let shots = self.share(SHOTS);
        let catalog = near(Mark::PhotoCatalog, Why::PhotoCatalog);
        let card = near(Mark::CameraCard, Why::CameraCard);
        let mut signs: Vec<Reason> = [
            (timed >= 0.4).then(|| Reason::of(Why::CameraNames, percent(timed))),
            catalog,
            card,
            near(Mark::Dated, Why::DatedFolders).filter(|r| r.value >= 3),
        ]
        .into_iter()
        .flatten()
        .collect();
        let raw_photos = raw >= 10 && self.share(one(Material::RawPhoto)) >= 0.3;
        if shots >= MOST && self.share(PHOTO) >= 0.1 {
            let telling = signs.iter().any(|r| r.why != Why::DatedFolders);
            if raw_photos || (named >= 0.6 && self.looked >= 20) {
                let sure = if shots >= 0.7 {
                    Sure::High
                } else {
                    Sure::Medium
                };
                found(Kind::Photos, sure, SHOTS, std::mem::take(&mut signs));
            } else if telling {
                found(
                    Kind::Photos,
                    Sure::Medium,
                    SHOTS,
                    std::mem::take(&mut signs),
                );
            }
        }

        if !project.is_empty() && files(Material::Source) >= 3 {
            let all = f64::from(self.all_files());
            let notes = if self.small_data() {
                files(Material::Dataset)
            } else {
                0
            };
            let code = f64::from(self.count(CODE) + notes) / all;
            // a folder with everything in it may have a repository at its top as well
            let sure = if code >= 0.5 {
                Sure::High
            } else {
                Sure::Medium
            };
            if code >= 0.2 {
                found(Kind::SourceProject, sure, Set(0), project);
            }
        }

        let info: Vec<Reason> = [
            near(Mark::Splits, Why::DatasetSplits),
            near(Mark::DatasetInfo, Why::DatasetInfo),
        ]
        .into_iter()
        .flatten()
        .collect();
        let small = pictures >= 1000 && named < 0.2 && size < 512 << 10;
        // `train` beside `val` some folders down, in a folder of many things, is only one of them
        let close = self.has(Mark::Splits, 1) || self.has(Mark::DatasetInfo, 1);
        let data = self.share(DATA);
        if !info.is_empty() && (data >= NEARLY_ALL || close && data >= 0.3) {
            let sure = if data >= MOST {
                Sure::High
            } else {
                Sure::Medium
            };
            found(Kind::Dataset, sure, DATA, info);
        } else if small && !info.is_empty() && self.share(PHOTO) >= MOST {
            let mut why = vec![Reason::of(Why::ManySmallPictures, pictures)];
            why.extend(info);
            found(Kind::Dataset, Sure::Medium, PHOTO, why);
        }

        if self.has(Mark::VideoDisc, 0) && self.share(one(Material::Video)) >= MOST {
            let why = vec![Reason::of(Why::VideoDisc, 1)];
            found(Kind::Videos, Sure::High, one(Material::Video), why);
        }
        let config = mark(Mark::ModelConfig, Why::ModelConfig);
        if config.is_some() && self.share(MODEL) >= MOST {
            let why = config.into_iter().collect();
            found(Kind::Models, Sure::High, MODEL, why);
        }
        if self.has(Mark::Uninstaller, 0) && self.share(one(Material::Program)) >= 0.2 {
            let why = vec![Reason::of(Why::Uninstaller, 1)];
            found(Kind::Software, Sure::High, one(Material::Program), why);
        }
        // of two as sure, the one that came first
        out.sort_by_key(|f| std::cmp::Reverse(f.sure));
        out
    }

    /// What it looks like by itself.
    pub fn look(&self) -> Look {
        self.look_told().0
    }

    /// The same, and whether more than the kind of most files speaks for it.
    fn look_told(&self) -> (Look, bool) {
        let mut out = Look {
            kind: Kind::Mixed,
            sure: None,
            also: None,
            count: 1,
            why: Vec::new(),
            parts: self.parts(),
            bytes: self.all_bytes(),
            files: self.all_files(),
            untold: Vec::new(),
            tree: 0,
        };
        out.parts.retain(|p| p.share >= 0.01);
        out.parts.truncate(PARTS);
        if out.files == 0 {
            out.kind = if self.linked > 0 {
                Kind::Linked
            } else {
                Kind::Empty
            };
            return (out, true);
        }
        let mut found = self.particular().into_iter();
        if let Some(first) = found.next() {
            out.kind = first.kind;
            out.sure = Some(first.sure);
            out.why = first.why;
            // training code is code, a photo folder has pictures: only what is as sure counts
            out.also = found
                .find(|f| {
                    f.sure == Sure::High && f.kind != first.kind && first.sure == Sure::Medium
                })
                .map(|f| f.kind);
            self.one_large(&mut out);
            return (out, true);
        }
        let most = |of: &[(Kind, Set)]| {
            of.iter()
                .map(|&(kind, of)| (kind, of, self.share(of)))
                .max_by(|a, b| a.2.total_cmp(&b.2))
                .filter(|m| m.2 >= MOST)
        };
        // models and the checkpoints they came from, neither most of it
        if let Some((kind, of, share)) = most(PLAIN).or_else(|| most(&[(Kind::Models, MODEL)])) {
            out.kind = kind;
            out.why = self.shares(of);
            // what can't be told is no guess at what it is
            out.sure = (kind != Kind::Unrecognised).then_some(if share >= NEARLY_ALL {
                Sure::High
            } else {
                Sure::Medium
            });
            self.one_large(&mut out);
        }
        (out, false)
    }

    /// One file is no folder of its kind: among many others it makes the guess a weaker one.
    fn one_large(&self, out: &mut Look) {
        let part = self.largest_part();
        if part >= 0.8 && self.all_files() > 20 {
            out.why.push(Reason::of(Why::OneLargeFile, percent(part)));
            let fixed = [
                Kind::SourceProject,
                Kind::PythonEnv,
                Kind::Game,
                Kind::VirtualMachine,
            ];
            if out.sure.is_some() && !fixed.contains(&out.kind) {
                out.sure = Some(Sure::Medium);
            }
        }
    }
}

impl Look {
    /// What it is called for the user: a mix by what is in it, and what isn't told by its extension.
    pub fn title(&self) -> String {
        let share = |of: Set| -> f64 {
            let of = self.parts.iter().filter(|p| of.has(p.material));
            of.map(|p| p.share).sum()
        };
        let told = self.parts.iter().filter(|p| !UNTOLD.has(p.material));
        let largest: Vec<&Part> = told.filter(|p| p.share >= 0.1).take(3).collect();
        // (two that make a third of it aren't what it is made of)
        let much = largest.iter().map(|p| p.share).sum::<f64>() >= MOST;
        let largest: Vec<&str> = largest.iter().map(|p| p.material.label()).collect();
        match (self.kind, largest.as_slice()) {
            (Kind::Mixed, []) => self.kind.label().into(),
            (Kind::Mixed, [one]) => tr!("一部分是{what}，其余很杂", what = *one),
            (Kind::Mixed, list) if share(UNTOLD) >= 0.3 => {
                tr!("{what}，和认不出的文件混在一起", what = list.join(t("、")))
            }
            (Kind::Mixed, list) if !much => {
                tr!("{what}较多，其余很杂", what = list.join(t("、")))
            }
            (Kind::Mixed, list) => tr!("{what}混在一起", what = list.join(t("、"))),
            (Kind::Unrecognised, known) => {
                let most = if !self.untold.is_empty() {
                    tr!(
                        "多数是 {ext} 文件，不认识这种扩展名",
                        ext = self.untold.join(t("、"))
                    )
                } else if share(one(Material::NoExtension)) >= MOST {
                    t("多数是没有扩展名的文件").into()
                } else {
                    self.kind.label().into()
                };
                if known.is_empty() {
                    return most;
                }
                tr!(
                    "{most}；另有{what}",
                    most = most,
                    what = known.join(t("、"))
                )
            }
            _ => self.kind.label().into(),
        }
    }

    /// In one line and the interface language: 「看起来是模型训练」, 「几类混在一起：视频 41%、压缩包 23%」.
    pub fn line(&self) -> String {
        let listed = |n: usize| {
            self.parts
                .iter()
                .take(n)
                .map(|p| format!("{} {}%", p.material.label(), percent(p.share)))
                .collect::<Vec<_>>()
                .join(t("、"))
        };
        match (self.sure, self.kind) {
            (Some(_), _) if self.count > 1 => {
                tr!(
                    "看起来是{what}，有 {n} 个",
                    what = self.kind.label(),
                    n = self.count
                )
            }
            (Some(_), _) => tr!("看起来是{what}", what = self.kind.label()),
            (None, Kind::Empty | Kind::Linked) => self.kind.label().into(),
            (None, _) => tr!(
                "{what}：{parts}",
                what = self.kind.label(),
                parts = listed(3)
            ),
        }
    }
}

/// What each folder of `profiles` looks like: by itself, or by the folders in it when these are
/// several of one kind.
pub fn looks(profiles: &Profiles) -> Vec<Look> {
    let n = profiles.list.len();
    let mut out: Vec<Option<Look>> = vec![None; n];
    let mut below: Vec<Vec<usize>> = vec![Vec::new(); n];
    for (i, p) in profiles.list.iter().enumerate() {
        if let Some(a) = p.above
            && p.far == 1
        {
            below[a as usize].push(i);
        }
    }
    for i in (0..n).rev() {
        let p = &profiles.list[i];
        let (mut look, particular) = p.all.look_told();
        // a project's own folders are parts of it
        let whole = [Mark::Project, Mark::Git, Mark::EngineProject]
            .iter()
            .any(|&m| p.all.has(m, 0));
        let home = look.kind == Kind::Home;
        // per kind: how many, their weight, whether all are sure, the largest of them
        let mut same = std::collections::BTreeMap::<Kind, (u32, i64, bool, usize)>::new();
        for &b in &below[i] {
            let Some(l) = out[b]
                .as_ref()
                .filter(|l| l.kind.countable() && !whole && !home)
            else {
                continue;
            };
            let e = same.entry(l.kind).or_insert((0, 0, true, b));
            e.0 += l.count;
            e.1 += profiles.list[b].all.total();
            e.2 &= l.sure == Some(Sure::High);
        }
        let part = |weight: i64| weight as f64 / p.all.total().max(1) as f64;
        // a run's signs reach up some folders: the nearest one with all of them is the run
        let from_below = |kind| !particular || kind == Kind::TrainingProject;
        if let Some((&kind, &(count, weight, high, first))) = same.iter().max_by_key(|s| s.1.1)
            && part(weight) >= 0.7
            && (count >= 2 || from_below(kind))
        {
            look.why = if count >= 2 {
                vec![Reason::of(Why::SeveralInside, i64::from(count))]
            } else {
                let mut why = out[first].as_ref().map_or_else(Vec::new, |l| l.why.clone());
                why.retain(|r| r.why != Why::Share && r.why != Why::OneFolder);
                why.insert(0, Reason::of(Why::OneFolder, percent(part(weight))));
                why
            };
            look.kind = kind;
            look.also = None;
            look.count = count;
            look.sure = Some(if high { Sure::High } else { Sure::Medium });
        }
        out[i] = Some(look);
    }
    out.into_iter().flatten().collect()
}

/// Says in a look that folders in it are made alike.
pub fn with_alike(look: &mut Look, n: u32) {
    if n > 0 && look.files > 0 {
        look.why.push(Reason::of(Why::AlikeFolders, i64::from(n)));
    }
}

const _: () = assert!(MATERIALS <= 64);
