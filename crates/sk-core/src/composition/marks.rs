//! Files and folders whose bare presence says what the folder around them is.

use sk_store::{Kind, NodeId, Nodes};

use super::material::fixed;
use crate::known::rules::{Library, Signs};

fixed! {
    /// A sign of what a folder is.
    Mark {
        Git = "git",
        /// the project file of a language or a build tool
        Project = "project_file",
        /// a project of a game engine
        EngineProject = "game_engine_project",
        /// libraries only games ship
        GameRuntime = "game_runtime",
        /// a shop's record of an installed game
        GameManifest = "game_manifest",
        /// state a training run keeps to go on from
        TrainState = "training_state",
        /// TensorBoard, Weights & Biases, MLflow …
        TrainLog = "training_log",
        /// a file or folder with the step of a run in its name
        Step = "numbered_checkpoints",
        /// a tokenizer or a model's description
        ModelConfig = "model_config",
        /// train / val / test side by side
        Splits = "dataset_splits",
        DatasetInfo = "dataset_info",
        PhotoCatalog = "photo_catalog",
        CameraCard = "camera_card",
        /// lights / darks / flats / bias side by side
        AstroFrames = "astronomy_frames",
        VmConfig = "vm_config",
        Uninstaller = "uninstaller",
        PythonEnv = "python_environment",
        VideoDisc = "video_disc",
        /// the standard folders of somebody's home, side by side
        Home = "home_folders",
        /// a folder named by a date
        Dated = "dated_folders",
    }
}

pub const MARKS: usize = Mark::ALL.len();

/// What a project is known by is said by the rules for known places ([`projects`]); these speak for
/// one as well, if not by themselves.
const FILES: &[(&str, Mark)] = &[
    ("requirements.txt", Mark::Project),
    ("makefile", Mark::Project),
    ("environment.yml", Mark::Project),
    ("steam_api.dll", Mark::GameRuntime),
    ("steam_api64.dll", Mark::GameRuntime),
    ("libsteam_api.so", Mark::GameRuntime),
    ("steam_appid.txt", Mark::GameRuntime),
    ("unityplayer.dll", Mark::GameRuntime),
    ("gameassembly.dll", Mark::GameRuntime),
    ("eossdk-win64-shipping.dll", Mark::GameRuntime),
    ("galaxy64.dll", Mark::GameRuntime),
    ("xgameruntime.dll", Mark::GameRuntime),
    ("trainer_state.json", Mark::TrainState),
    ("training_args.bin", Mark::TrainState),
    ("optimizer.pt", Mark::TrainState),
    ("optimizer.bin", Mark::TrainState),
    ("scheduler.pt", Mark::TrainState),
    ("latest_checkpointed_iteration.txt", Mark::TrainState),
    ("tokenizer.json", Mark::ModelConfig),
    ("tokenizer.model", Mark::ModelConfig),
    ("tokenizer_config.json", Mark::ModelConfig),
    ("generation_config.json", Mark::ModelConfig),
    ("model.safetensors.index.json", Mark::ModelConfig),
    ("model_index.json", Mark::ModelConfig),
    ("adapter_config.json", Mark::ModelConfig),
    ("dataset_info.json", Mark::DatasetInfo),
    ("dataset_infos.json", Mark::DatasetInfo),
    ("dataset_dict.json", Mark::DatasetInfo),
    (".picasa.ini", Mark::PhotoCatalog),
    ("uninstall.exe", Mark::Uninstaller),
    ("unins000.exe", Mark::Uninstaller),
    ("pyvenv.cfg", Mark::PythonEnv),
];

const FOLDERS: &[(&str, Mark)] = &[
    (".git", Mark::Git),
    (".egstore", Mark::GameManifest),
    ("wandb", Mark::TrainLog),
    ("mlruns", Mark::TrainLog),
    ("lightning_logs", Mark::TrainLog),
    ("conda-meta", Mark::PythonEnv),
    ("dcim", Mark::CameraCard),
    ("bdmv", Mark::VideoDisc),
    ("video_ts", Mark::VideoDisc),
];

/// By extension, whatever the name.
const EXTENSIONS: &[(&str, Mark)] = &[
    ("lrcat", Mark::PhotoCatalog),
    ("cocatalog", Mark::PhotoCatalog),
    ("vmx", Mark::VmConfig),
    ("vbox", Mark::VmConfig),
    ("vmcx", Mark::VmConfig),
];

/// Names of folders that say something only when several lie side by side.
const SPLITS: &[&str] = &["train", "val", "valid", "validation", "test", "dev", "eval"];
const FRAMES: &[&str] = &[
    "lights",
    "light",
    "darks",
    "dark",
    "flats",
    "flat",
    "bias",
    "biases",
    "offsets",
    "darkflats",
    "亮场",
    "暗场",
    "平场",
    "偏置",
];

const HOMES: &[&str] = &[
    "documents",
    "downloads",
    "desktop",
    "pictures",
    "music",
    "videos",
    "movies",
    "appdata",
    "library",
    ".ssh",
    ".cache",
    ".config",
    ".local",
    "文档",
    "下载",
    "桌面",
    "图片",
    "音乐",
    "视频",
];

type ByStart = [Vec<(Box<[u8]>, Mark)>; 256];

/// Finds the marks among the names of a scan.
pub struct Finder {
    files: ByStart,
    folders: ByStart,
    /// per extension id: the mark + 1
    exts: Vec<u8>,
}

fn by_start(all: &[(&str, Mark)]) -> ByStart {
    let mut out: ByStart = std::array::from_fn(|_| Vec::new());
    for &(n, m) in all {
        out[n.as_bytes()[0] as usize].push((n.as_bytes().into(), m));
    }
    out
}

fn named(all: &ByStart, name: &[u8]) -> Option<Mark> {
    let first = name.first()?.to_ascii_lowercase();
    all[first as usize]
        .iter()
        .find(|(n, _)| n.eq_ignore_ascii_case(name))
        .map(|f| f.1)
}

/// What by itself makes a folder a project ([`crate::known::rules`]): its name, whether it is a
/// folder, and the mark.
fn projects(lib: &Library) -> impl Iterator<Item = (&[u8], bool, Mark)> {
    lib.rules.iter().filter(|r| r.project).flat_map(|r| {
        let engine = ["unity-project", "unreal-project", "godot-project"].contains(&&*r.id);
        let mark = if engine {
            Mark::EngineProject
        } else {
            Mark::Project
        };
        r.holds.iter().filter_map(move |s| match s {
            Signs::All(l) if l.len() == 1 && l[0].segs.len() == 1 => {
                Some((&*l[0].segs[0].text, l[0].dir, mark))
            }
            _ => None,
        })
    })
}

impl Finder {
    pub fn new<S: AsRef<str>>(ext_table: &[S]) -> Finder {
        let lib = crate::known::rules::builtin();
        let (mut files, mut folders) = (by_start(FILES), by_start(FOLDERS));
        let mut exts: Vec<(Box<[u8]>, Mark)> = EXTENSIONS
            .iter()
            .map(|(e, m)| (e.as_bytes().into(), *m))
            .collect();
        for (name, dir, mark) in projects(&lib) {
            match name.strip_prefix(b"*.") {
                Some(ext) if !dir => exts.push((ext.into(), mark)),
                Some(_) => {}
                None => {
                    let to = if dir { &mut folders } else { &mut files };
                    to[name[0] as usize].push((name.into(), mark));
                }
            }
        }
        Finder {
            files,
            folders,
            exts: ext_table
                .iter()
                .map(|e| {
                    let e = e.as_ref().as_bytes();
                    let mark = exts.iter().find(|x| x.0.eq_ignore_ascii_case(e));
                    mark.map_or(0, |m| m.1 as u8 + 1)
                })
                .collect(),
        }
    }

    #[inline]
    pub fn file(&self, name: &[u8], ext: u16) -> Option<Mark> {
        if let Some(&m) = self.exts.get(ext as usize)
            && m > 0
        {
            return Some(Mark::ALL[m as usize - 1]);
        }
        if let Some(m) = named(&self.files, name) {
            return Some(m);
        }
        let first = name.first()?;
        let like = |a: &str, z: &str| {
            name.len() > a.len() + z.len()
                && name[..a.len()].eq_ignore_ascii_case(a.as_bytes())
                && name[name.len() - z.len()..].eq_ignore_ascii_case(z.as_bytes())
        };
        match first.to_ascii_lowercase() {
            b'a' if like("appmanifest_", ".acf") => Some(Mark::GameManifest),
            b'g' if like("goggame-", ".info") => Some(Mark::GameManifest),
            b'e' if super::material::tensorboard(name) => Some(Mark::TrainLog),
            _ => None,
        }
    }

    #[inline]
    pub fn folder(&self, name: &[u8]) -> Option<Mark> {
        named(&self.folders, name)
    }
}

/// Which of the names that count only together a folder has.
#[derive(Default, Clone, Copy)]
pub struct Beside {
    splits: u16,
    frames: u16,
    homes: u32,
}

impl Beside {
    #[inline]
    pub fn folder(&mut self, name: &[u8]) {
        if name.len() > 12 {
            return;
        }
        let at = |all: &[&str]| {
            all.iter()
                .position(|n| n.as_bytes().eq_ignore_ascii_case(name))
        };
        if let Some(i) = at(SPLITS) {
            self.splits |= 1 << i;
        } else if let Some(i) = at(FRAMES) {
            self.frames |= 1 << i;
        } else if let Some(i) = at(HOMES) {
            self.homes |= 1 << i;
        }
    }

    pub fn marks(self) -> impl Iterator<Item = Mark> {
        // `train` has to be there: `test` and `dev` lie side by side in many a project
        let splits = self.splits & 1 == 1 && self.splits.count_ones() >= 2;
        let frames = self.frames.count_ones() >= 2;
        let home = self.homes.count_ones() >= 3;
        [
            (splits, Mark::Splits),
            (frames, Mark::AstroFrames),
            (home, Mark::Home),
        ]
        .into_iter()
        .filter_map(|(yes, m)| yes.then_some(m))
    }
}

/// How many of a folder's folders are made alike: the same names (digits apart) of folders and the
/// same extensions of files right in them. 0 when fewer than three are, or fewer than half.
pub fn alike(nodes: &Nodes, folder: NodeId) -> u32 {
    use std::hash::{Hash, Hasher};
    const FOLDERS: usize = 512;
    const ITEMS: usize = 64;
    let mut shapes = std::collections::HashMap::<u64, u32>::new();
    let mut all = 0;
    for d in nodes
        .children(folder)
        .filter(|&c| nodes.is_dir(c))
        .take(FOLDERS)
    {
        let mut shape: Vec<u64> = nodes
            .children(d)
            .take(ITEMS)
            .map(|c| {
                let mut h = std::hash::DefaultHasher::new();
                if nodes.kind(c) == Kind::Dir {
                    let name = nodes.name_bytes(c);
                    let mut digit = false;
                    for &b in name {
                        if b.is_ascii_digit() {
                            if !digit {
                                b'0'.hash(&mut h);
                            }
                            digit = true;
                        } else {
                            digit = false;
                            b.to_ascii_lowercase().hash(&mut h);
                        }
                    }
                } else {
                    (0xffu8, nodes.ext(c)).hash(&mut h);
                }
                h.finish()
            })
            .collect();
        if shape.is_empty() {
            continue;
        }
        all += 1;
        shape.sort_unstable();
        shape.dedup();
        let mut h = std::hash::DefaultHasher::new();
        shape.hash(&mut h);
        *shapes.entry(h.finish()).or_default() += 1;
    }
    let most = shapes.into_values().max().unwrap_or(0);
    if most >= 3 && most * 2 >= all {
        most
    } else {
        0
    }
}
