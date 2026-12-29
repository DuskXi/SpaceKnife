//! A folder's space sorted by what it is for: a large folder is taken apart, and what serves the
//! same purpose in different places is put together.
//!
//! What an insight rule knows by its place comes first ([`crate::insights`]), then the known places
//! ([`crate::known`]), then what a folder looks like, and files that lie in no such folder go by their own kind. Every byte is in exactly
//! one group.

use std::collections::HashMap;

use rayon::prelude::*;
use sk_store::{NodeId, Nodes, StoreError};

use super::in_tree::{self, InTree};
use super::look::{Kind, Look, NEARLY_ALL, Sure, Why, looks};
use super::material::{BY_PLACE, MATERIALS, Material, fixed};
use super::profile::{Below, Profiles, Tally};
use crate::i18n::t;
use crate::insights::{self, InsightKind};
use crate::known::find::Found;
use crate::known::rules::{Leaf, Rule};
use crate::layout::Classes;

fixed! {
    /// What space is used for.
    Purpose {
        Models = "models_and_training",
        Data = "data",
        Photos = "photos_and_pictures",
        Astronomy = "astronomy",
        Video = "video",
        Audio = "audio",
        Design = "design_and_3d",
        Code = "code",
        Build = "build_and_packages",
        Games = "games",
        Virtual = "virtual_machines",
        Software = "software",
        Archives = "archives_and_installers",
        Backups = "backups",
        Databases = "databases",
        Documents = "documents",
        Chat = "chat",
        Cache = "caches",
        Logs = "logs_and_temporary",
        System = "system",
        Other = "other",
    }
}

const PURPOSES: usize = Purpose::ALL.len();

impl Purpose {
    pub fn label(self) -> &'static str {
        match self {
            Purpose::Models => t("模型和训练"),
            Purpose::Data => t("数据文件和数据集"),
            Purpose::Photos => t("照片和图片"),
            Purpose::Astronomy => t("天文图像"),
            Purpose::Video => t("视频"),
            Purpose::Audio => t("音频"),
            Purpose::Design => t("设计和三维"),
            Purpose::Code => t("代码和项目"),
            Purpose::Build => t("编译产物和依赖包"),
            Purpose::Games => t("游戏"),
            Purpose::Virtual => t("虚拟机"),
            Purpose::Software => t("软件和应用数据"),
            Purpose::Archives => t("压缩包、镜像和安装包"),
            Purpose::Backups => t("备份"),
            Purpose::Databases => t("数据库"),
            Purpose::Documents => t("文档"),
            Purpose::Chat => t("聊天数据"),
            Purpose::Cache => t("缓存"),
            Purpose::Logs => t("日志和名字像临时文件的"),
            Purpose::System => t("系统文件"),
            Purpose::Other => t("说不准用途的"),
        }
    }

    pub fn of(m: Material) -> Purpose {
        match m {
            Material::Weights | Material::Checkpoint | Material::TrainLog => Purpose::Models,
            Material::Dataset
            | Material::Science
            | Material::Map
            | Material::Medical
            | Material::Genome => Purpose::Data,
            Material::Astro => Purpose::Astronomy,
            Material::RawPhoto | Material::Picture => Purpose::Photos,
            Material::Video | Material::VideoProject => Purpose::Video,
            Material::Audio | Material::AudioProject => Purpose::Audio,
            Material::Design | Material::Model3d => Purpose::Design,
            Material::Source | Material::History => Purpose::Code,
            Material::Build | Material::Package => Purpose::Build,
            Material::Program | Material::Font => Purpose::Software,
            Material::GameAsset | Material::GameData | Material::Rom => Purpose::Games,
            Material::VmDisk => Purpose::Virtual,
            Material::Installer | Material::DiskImage | Material::Archive => Purpose::Archives,
            Material::Backup => Purpose::Backups,
            Material::Database => Purpose::Databases,
            Material::Document | Material::Ebook | Material::Mail => Purpose::Documents,
            Material::Log | Material::Dump | Material::Temp => Purpose::Logs,
            Material::AppData => Purpose::Software,
            Material::Chat => Purpose::Chat,
            Material::Cache => Purpose::Cache,
            Material::System => Purpose::System,
            Material::Text | Material::Unknown | Material::NoExtension => Purpose::Other,
        }
    }

    fn of_kind(k: Kind) -> Purpose {
        match k {
            Kind::TrainingProject | Kind::Checkpoints | Kind::Models => Purpose::Models,
            Kind::Dataset
            | Kind::DataFiles
            | Kind::Science
            | Kind::Maps
            | Kind::Medical
            | Kind::Genome => Purpose::Data,
            Kind::Photos | Kind::Pictures => Purpose::Photos,
            Kind::Astronomy => Purpose::Astronomy,
            Kind::Videos | Kind::VideoProject => Purpose::Video,
            Kind::Audio | Kind::AudioProject => Purpose::Audio,
            Kind::Design | Kind::Models3d => Purpose::Design,
            Kind::SourceProject | Kind::SourceFiles | Kind::History => Purpose::Code,
            Kind::BuildOutput | Kind::PythonEnv | Kind::Packages => Purpose::Build,
            Kind::Game | Kind::GameFiles | Kind::Roms => Purpose::Games,
            Kind::Software | Kind::Fonts | Kind::AppData => Purpose::Software,
            Kind::Chat => Purpose::Chat,
            Kind::Cache => Purpose::Cache,
            Kind::System => Purpose::System,
            Kind::Installers | Kind::DiskImages | Kind::Archives => Purpose::Archives,
            Kind::VirtualMachine | Kind::VirtualDisks => Purpose::Virtual,
            Kind::Backups => Purpose::Backups,
            Kind::Databases => Purpose::Databases,
            Kind::Logs | Kind::Temporary => Purpose::Logs,
            Kind::Documents | Kind::Ebooks | Kind::Mail => Purpose::Documents,
            Kind::TextFiles
            | Kind::Home
            | Kind::Mixed
            | Kind::Unrecognised
            | Kind::Linked
            | Kind::Empty => Purpose::Other,
        }
    }

    fn of_rule(rule: &str, kind: InsightKind) -> Purpose {
        // what these hold says more than whose it is
        match rule {
            "ollama-models" | "lmstudio-models" | "huggingface-cache" | "torch-cache" => {
                return Purpose::Models;
            }
            "git-repo" | "git-objects" => return Purpose::Code,
            "photos-library" => return Purpose::Photos,
            "ios-backups" => return Purpose::Backups,
            "outlook-ost" => return Purpose::Documents,
            _ => {}
        }
        match kind {
            InsightKind::App => Purpose::Software,
            InsightKind::Cache => Purpose::Cache,
            InsightKind::Build => Purpose::Build,
            InsightKind::Vm => Purpose::Virtual,
            InsightKind::Chat => Purpose::Chat,
            InsightKind::Game => Purpose::Games,
            InsightKind::System => Purpose::System,
        }
    }
}

impl Purpose {
    /// What a known place is for; None where its files say it better, each for itself.
    fn of_place(r: &Rule) -> Option<Purpose> {
        use sk_protocol::known::KnownKind as K;
        // (what is known by what it holds alone, such as a training run, is told by its contents:
        // here they are weighed)
        let by_holding = !r.holds.is_empty() && r.kind == K::Ai;
        if r.generic || r.project || by_holding {
            return None;
        }
        Some(match (r.leaf, r.kind) {
            (Some(Leaf::Vcs), _) => Purpose::Code,
            (Some(Leaf::DevCache), _) => Purpose::Cache,
            (Some(_), _) => Purpose::Build,
            (_, K::Game) => Purpose::Games,
            (_, K::Cache) => Purpose::Cache,
            (_, K::Vm) => Purpose::Virtual,
            (_, K::Ai) => Purpose::Models,
            (_, K::Browser) => Purpose::Software,
            (_, K::Chat) => Purpose::Chat,
            (_, K::Backup) => Purpose::Backups,
            (_, K::Dev | K::Cloud | K::Media | K::Software | K::System) => return None,
        })
    }
}

/// Rules that go by a name many things have (`out`, `build`): what is in the folder outweighs them.
const BY_COMMON_NAME: &[&str] = &["build-output"];

/// What put a folder in its group.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum By {
    /// an insight rule, or a known place: where it lies, its name, what is in it
    Rule,
    /// it lies where programs or the system keep their things
    Place,
    /// what it looks like
    Look,
    /// the kind of the files themselves
    Files,
}

impl By {
    pub fn as_str(self) -> &'static str {
        match self {
            By::Rule => "rule",
            By::Place => "place",
            By::Look => "contents",
            By::Files => "files",
        }
    }
}

/// A folder in a group.
#[derive(Clone, Debug, PartialEq)]
pub struct Place {
    pub node: NodeId,
    pub by: By,
    /// what it looks like
    pub kind: Option<Kind>,
    pub sure: Option<Sure>,
    /// what the rule calls it, in the interface language ([`By::Rule`]): words of a rule, which may
    /// be the user's, for the interface only
    pub rule: Option<String>,
    /// only some of what is in it: the rest is in other groups
    pub partly: bool,
    /// allocated bytes
    pub bytes: i64,
    /// what the shares go by: `bytes`, or the sizes where hardly anything is on this disk
    pub weight: i64,
    pub files: u32,
}

/// What serves one purpose.
#[derive(Clone, Debug, PartialEq)]
pub struct Group {
    pub purpose: Purpose,
    pub bytes: i64,
    pub weight: i64,
    pub files: u32,
    /// the largest first
    pub places: Vec<Place>,
    /// how many places aren't named, and how much is in them
    pub more: u32,
    pub more_bytes: i64,
    /// what most of its files are in the class tree (`Groups::tree`), by its third level
    pub detail: Option<u8>,
}

/// A folder sorted by what its space is for, the largest group first.
#[derive(Clone, Debug, PartialEq)]
pub struct Groups {
    pub bytes: i64,
    pub weight: i64,
    pub files: u32,
    pub list: Vec<Group>,
    /// the version of the class tree the groups' `detail`s are of; 0: they weren't asked for
    pub tree: u64,
}

/// Folders looked at one by one, at most; what is in smaller ones counts with the folder they lie
/// in.
const FOLDERS: usize = 4096;
/// The smallest part of the whole that a folder or a place in a group takes (1/n).
const LEAST: i64 = 2000;

/// The part of a project a folder in it takes to be a group's own: one a rule names, and any other.
const CARVE_NAMED: f64 = 0.05;
const CARVE: f64 = 0.2;

struct Sorting<'a> {
    nodes: &'a Nodes,
    found: Option<&'a Found>,
    profiles: &'a Profiles,
    looks: &'a [Look],
    /// by sizes, not by the space on disk ([`Tally::logical`] of the whole)
    logical: bool,
    below: Vec<Vec<usize>>,
    out: Vec<Vec<Place>>,
    /// per folder that was sorted by itself, what each material in it went to: also of the folders
    /// in it that have none
    went: Vec<Option<Went>>,
}

type Went = [Purpose; MATERIALS];

/// What files of a material are for that lie among others, and whether that is by where they lie.
fn loose(material: Material, area: Area) -> (Purpose, bool) {
    match Purpose::of(material) {
        // what nothing is known of is the program's whose data lies there
        Purpose::Other if area == Area::AppData => (Purpose::Software, true),
        p => (p, BY_PLACE.has(material)),
    }
}

/// Counts taken out of a folder's.
#[derive(Clone)]
struct Rest {
    /// what the shares go by, for the whole that is sorted
    weight: [i64; MATERIALS],
    bytes: [i64; MATERIALS],
    files: [u32; MATERIALS],
}

impl Rest {
    fn of(t: &Tally, logical: bool) -> Rest {
        Rest {
            weight: if logical { t.sizes } else { t.bytes },
            bytes: t.bytes,
            files: t.files,
        }
    }
    fn without(&mut self, t: &Tally, logical: bool) {
        let weight = if logical { &t.sizes } else { &t.bytes };
        for (i, w) in weight.iter().enumerate() {
            self.weight[i] -= w;
            self.bytes[i] -= t.bytes[i];
            self.files[i] -= t.files[i];
        }
    }
    fn sum(&self) -> (i64, i64, u32) {
        (
            self.weight.iter().sum(),
            self.bytes.iter().sum(),
            self.files.iter().sum(),
        )
    }
}

/// Where programs and the system keep their things: what lies there is theirs, whatever it is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Area {
    /// the user's own
    User,
    System,
    Programs,
    /// the settings and data of programs in a home folder
    AppData,
}

impl Area {
    /// The area of `node`, which lies in a folder of area `above`.
    fn of(nodes: &Nodes, node: NodeId, above: Area) -> Area {
        const SYSTEM: &[&str] = &[
            "windows",
            "system volume information",
            "system",
            "private",
            "bin",
            "sbin",
            "lib",
            "lib32",
            "lib64",
            "boot",
            "etc",
            "var",
            "run",
            "dev",
            "proc",
            "sys",
        ];
        const PROGRAMS: &[&str] = &[
            "program files",
            "program files (x86)",
            "programdata",
            "applications",
            "library",
            "usr",
            "opt",
            "snap",
        ];
        const APPDATA: &[&str] = &["appdata", "library", ".local", ".config"];
        if above != Area::User || node == 0 {
            return above;
        }
        let up = nodes.parent(node);
        if up <= 0 {
            return above;
        }
        let up = up as NodeId;
        let name = nodes.name_bytes(node);
        let is = |of: &[&str]| of.iter().any(|n| name.eq_ignore_ascii_case(n.as_bytes()));
        if nodes.parent(up) == 0 {
            // right in a drive
            let root = nodes.name_bytes(up);
            let drive = root == b"/" || root.len() <= 3 && root.get(1) == Some(&b':');
            return if !drive {
                above
            } else if is(SYSTEM) || name.starts_with(b"$NTFS") {
                Area::System
            } else if is(PROGRAMS) {
                Area::Programs
            } else {
                above
            };
        }
        let homes = nodes.parent(up);
        let home = homes > 0 && {
            let n = nodes.name_bytes(homes as NodeId);
            n.eq_ignore_ascii_case(b"users") || n.eq_ignore_ascii_case(b"home")
        };
        if home && is(APPDATA) {
            Area::AppData
        } else {
            above
        }
    }
}

impl Sorting<'_> {
    /// What a rule says of this very folder (not of one it lies in).
    fn rule(&self, i: usize) -> Option<Purpose> {
        let node = self.profiles.list[i].node;
        if i == 0 || node == 0 {
            return None;
        }
        // an extension pack's word isn't SpaceKnife's
        let r =
            insights::match_node(self.nodes, node, None).filter(|r| !r.inside && r.pack.is_empty());
        let Some(r) = r else {
            return place_rules(self.nodes, self.found?, node).find_map(Purpose::of_place);
        };
        let looks = &self.looks[i];
        if BY_COMMON_NAME.contains(&r.rule.as_str())
            && looks.sure == Some(Sure::High)
            && !matches!(
                Purpose::of_kind(looks.kind),
                Purpose::Code | Purpose::Software
            )
        {
            return None;
        }
        Some(Purpose::of_rule(&r.rule, r.kind))
    }

    /// The purpose of a folder that is one thing.
    fn one_thing(&self, i: usize) -> Option<Purpose> {
        let l = &self.looks[i];
        let sure = l.sure?;
        // it is so by a folder in it, which speaks for itself; or all there is known of it is where
        // it lies, and that is as true of each folder in it
        let placed = matches!(l.kind, Kind::AppData | Kind::System);
        if l.kind == Kind::Home || placed || l.why.iter().any(|r| r.why == Why::OneFolder) {
            return None;
        }
        let share: f64 = l
            .parts
            .iter()
            .filter(|p| Purpose::of(p.material) == Purpose::of_kind(l.kind))
            .map(|p| p.share)
            .sum();
        let whole = match l.kind {
            Kind::SourceProject
            | Kind::TrainingProject
            | Kind::VideoProject
            | Kind::AudioProject
            | Kind::Game
            | Kind::VirtualMachine
            | Kind::PythonEnv => l.count == 1,
            Kind::Software => sure == Sure::High,
            _ => share >= NEARLY_ALL,
        };
        whole.then(|| Purpose::of_kind(l.kind))
    }

    /// Whether what lies in it belongs together, whatever each part is.
    fn project(&self, i: usize) -> bool {
        matches!(
            self.looks[i].kind,
            Kind::SourceProject
                | Kind::TrainingProject
                | Kind::VideoProject
                | Kind::AudioProject
                | Kind::Game
                | Kind::VirtualMachine
                | Kind::Software
                | Kind::PythonEnv
        )
    }

    /// The purpose a folder has for itself when that is another than `home`.
    fn other(&self, i: usize, home: Purpose, whole: i64, least: f64) -> bool {
        let part = self.profiles.list[i].all.total() as f64 / whole.max(1) as f64;
        match self.rule(i) {
            Some(p) => p != home && part >= CARVE_NAMED,
            None => {
                part >= least
                    && self.looks[i].sure == Some(Sure::High)
                    && self.one_thing(i).is_some_and(|p| p != home)
            }
        }
    }

    fn put(
        &mut self,
        p: Purpose,
        i: usize,
        by: By,
        partly: bool,
        (weight, bytes, files): (i64, i64, u32),
    ) {
        if files == 0 {
            return;
        }
        let look = &self.looks[i];
        self.out[p as usize].push(Place {
            node: self.profiles.list[i].node,
            by,
            kind: (!matches!(by, By::Files | By::Place)).then_some(look.kind),
            sure: look.sure.filter(|_| !matches!(by, By::Files | By::Place)),
            rule: None,
            partly,
            bytes,
            weight,
            files,
        });
    }

    fn sort(&mut self, i: usize, above: Area) {
        if let Some(p) = self.rule(i) {
            let all = Rest::of(&self.profiles.list[i].all, self.logical).sum();
            self.went[i] = Some([p; MATERIALS]);
            return self.put(p, i, By::Rule, false, all);
        }
        let area = Area::of(self.nodes, self.profiles.list[i].node, above);
        match area {
            Area::System => return self.program(i, Purpose::System),
            // each program by itself
            Area::Programs if above != area || i == 0 => {
                for b in self.below[i].clone() {
                    self.sort(b, area);
                }
                let own = Rest::of(&self.profiles.list[i].own, self.logical).sum();
                self.went[i] = Some([Purpose::Software; MATERIALS]);
                return self.put(Purpose::Software, i, By::Place, true, own);
            }
            Area::Programs => return self.program(i, Purpose::Software),
            Area::AppData | Area::User => {}
        }
        let whole = self.profiles.list[i].all.total();
        // nearly all of it one kind of file, and yet a folder of another in it: apart
        let home = self.one_thing(i).filter(|&home| {
            self.project(i)
                || !self.below[i]
                    .iter()
                    .any(|&b| self.other(b, home, whole, CARVE_NAMED))
        });
        let Some(home) = home else {
            // several things: each folder by itself, and the files by their kind
            for b in self.below[i].clone() {
                self.sort(b, area);
            }
            let own = Rest::of(&self.profiles.list[i].own, self.logical);
            self.went[i] = Some(std::array::from_fn(|m| loose(Material::ALL[m], area).0));
            return self.files(i, &own, area);
        };
        let mut rest = Rest::of(&self.profiles.list[i].all, self.logical);
        let mut apart = false;
        self.went[i] = Some([home; MATERIALS]);
        let kind = self.looks[i].kind;
        if !matches!(
            kind,
            Kind::Game | Kind::VirtualMachine | Kind::Software | Kind::PythonEnv
        ) {
            let least = if self.project(i) { CARVE } else { CARVE_NAMED };
            apart = self.carve(i, home, whole, least, area, &mut rest);
        }
        self.files_of_project(i, area, &mut rest, &mut apart);
        self.put(home, i, By::Look, apart, rest.sum());
    }

    /// Sorts the folders in a project that are for something else and large by themselves; whether
    /// there are any.
    fn carve(
        &mut self,
        i: usize,
        home: Purpose,
        whole: i64,
        least: f64,
        area: Area,
        rest: &mut Rest,
    ) -> bool {
        let mut any = false;
        for b in self.below[i].clone() {
            let part = self.profiles.list[b].all.total() as f64 / whole.max(1) as f64;
            if part < CARVE_NAMED {
                continue;
            }
            if self.other(b, home, whole, least) {
                rest.without(&self.profiles.list[b].all, self.logical);
                self.sort(b, area);
                any = true;
            } else {
                any |= self.carve(b, home, whole, least, area, rest);
            }
        }
        any
    }

    /// Files of a project that are for something else and much of it.
    fn files_of_project(&mut self, i: usize, area: Area, rest: &mut Rest, apart: &mut bool) {
        if !matches!(self.looks[i].kind, Kind::SourceProject) {
            return;
        }
        let total = rest.sum().0;
        let mut other = Rest::of(&self.profiles.list[i].all, self.logical);
        let small_data = self.profiles.list[i].all.small_data();
        let mut any = false;
        for (m, &material) in Material::ALL.iter().enumerate() {
            let p = Purpose::of(material);
            let part_of_it = matches!(
                p,
                Purpose::Code
                    | Purpose::Build
                    | Purpose::Photos
                    | Purpose::Software
                    | Purpose::Documents
                    | Purpose::Other
            ) || material == Material::Dataset && small_data;
            if !part_of_it && rest.weight[m] as f64 >= CARVE * total as f64 {
                (other.weight[m], other.bytes[m], other.files[m]) =
                    (rest.weight[m], rest.bytes[m], rest.files[m]);
                (rest.weight[m], rest.bytes[m], rest.files[m]) = (0, 0, 0);
                if let Some(went) = &mut self.went[i] {
                    went[m] = loose(material, area).0;
                }
                any = true;
            } else {
                (other.weight[m], other.bytes[m], other.files[m]) = (0, 0, 0);
            }
        }
        if any {
            *apart = true;
            self.files(i, &other, area);
        }
    }

    /// A program's folder, or the system's: all of it, but for what a rule names and what somebody
    /// put there to use with the program (games, machines, models).
    fn program(&mut self, i: usize, home: Purpose) {
        if self.guest(i) {
            let all = Rest::of(&self.profiles.list[i].all, self.logical).sum();
            let p = Purpose::of_kind(self.looks[i].kind);
            self.went[i] = Some([p; MATERIALS]);
            return self.put(p, i, By::Look, false, all);
        }
        self.went[i] = Some([home; MATERIALS]);
        let mut rest = Rest::of(&self.profiles.list[i].all, self.logical);
        let apart = self.guests(i, &mut rest);
        self.put(home, i, By::Place, apart, rest.sum());
    }

    fn guest(&self, i: usize) -> bool {
        let l = &self.looks[i];
        l.count == 1
            && l.sure == Some(Sure::High)
            && !l.why.iter().any(|r| r.why == Why::OneFolder)
            && matches!(
                l.kind,
                Kind::Game
                    | Kind::VirtualMachine
                    | Kind::Models
                    | Kind::Checkpoints
                    | Kind::TrainingProject
                    | Kind::PythonEnv
            )
    }

    fn guests(&mut self, i: usize, rest: &mut Rest) -> bool {
        let mut any = false;
        for b in self.below[i].clone() {
            let rule = self.rule(b);
            if rule.is_none() && !self.guest(b) {
                any |= self.guests(b, rest);
                continue;
            }
            rest.without(&self.profiles.list[b].all, self.logical);
            let all = Rest::of(&self.profiles.list[b].all, self.logical).sum();
            let (p, by) = match rule {
                Some(p) => (p, By::Rule),
                None => (Purpose::of_kind(self.looks[b].kind), By::Look),
            };
            self.went[b] = Some([p; MATERIALS]);
            self.put(p, b, by, false, all);
            any = true;
        }
        any
    }

    /// Files by their own kind.
    fn files(&mut self, i: usize, files: &Rest, area: Area) {
        // by themselves, and by where they lie
        let mut sums = [[(0i64, 0i64, 0u32); PURPOSES]; 2];
        for (m, &material) in Material::ALL.iter().enumerate() {
            let (p, placed) = loose(material, area);
            let s = &mut sums[usize::from(placed)][p as usize];
            s.0 += files.weight[m];
            s.1 += files.bytes[m];
            s.2 += files.files[m];
        }
        for (sums, by) in sums.into_iter().zip([By::Files, By::Place]) {
            for (&p, sum) in Purpose::ALL.iter().zip(sums) {
                self.put(p, i, by, true, sum);
            }
        }
    }
}

/// What the rule that put `node` in its group calls it: an insight rule before a known place.
fn rule_name(nodes: &Nodes, found: Option<&Found>, node: NodeId) -> Option<String> {
    let insight = insights::match_node(nodes, node, None);
    if let Some(i) = insight.filter(|r| !r.inside && r.pack.is_empty()) {
        return Some(i.title);
    }
    let found = found?;
    let mut rules = place_rules(nodes, found, node);
    let rule = rules.find(|r| Purpose::of_place(r).is_some())?;
    Some(rule.name().to_owned())
}

/// The rules by which a folder is a known place.
fn place_rules<'a>(
    nodes: &Nodes,
    found: &'a Found,
    node: NodeId,
) -> impl Iterator<Item = &'a Rule> {
    let sure = found.ending(node).filter(|h| h.sure).map(|h| h.rule);
    let each = found.room(nodes.parent(node).max(0) as NodeId);
    let rules = &found.lib.rules;
    sure.chain(each).map(move |r| &rules[r as usize])
}

/// Sorts what is in `node`, naming at most `most` places of each group. `found`: the known places
/// of the scan.
pub fn groups(
    nodes: &Nodes,
    node: NodeId,
    most: usize,
    found: Option<&Found>,
) -> Result<Groups, StoreError> {
    Ok(sorted(nodes, node, most, found, |_, _, _| ())?.0)
}

/// The same, with what the class tree has the files of each group as.
pub fn groups_in(
    nodes: &Nodes,
    node: NodeId,
    most: usize,
    classes: &Classes,
) -> Result<Groups, StoreError> {
    let found = classes.found().map(|f| &**f);
    let mut in_tree = InTree::new(nodes, classes);
    let each = |id, owner, m| in_tree.add(id, owner, m);
    let (mut out, by) = sorted(nodes, node, most, found, each)?;
    let tree = &classes.kinds.tree;
    let mut sums = vec![vec![[(0, 0); 2]; tree.details()]; PURPOSES];
    let went = by.all();
    let went = |owner: u32, m: Material| Some(went.get(owner as usize)?.as_ref()?[m as usize]);
    for (&(owner, m, detail, own), &sum) in in_tree.sums() {
        if let Some(p) = went(owner, m) {
            in_tree::more(
                &mut sums[p as usize][detail as usize][usize::from(own)],
                sum,
            );
        }
    }
    for (&id, &(purpose, owner, m)) in &by.single {
        let (detail, own, (bytes, files)) = in_tree.of(id);
        let at = (detail as usize, usize::from(own));
        if let Some(p) = went(owner, m) {
            in_tree::more(&mut sums[p as usize][at.0][at.1], (-bytes, -files));
            in_tree::more(&mut sums[purpose as usize][at.0][at.1], (bytes, files));
        }
    }
    for g in &mut out.list {
        g.detail = in_tree::mostly(tree, &sums[g.purpose as usize], false);
    }
    out.tree = tree.version;
    Ok(out)
}

/// Where the files went that [`groups`] sorted.
struct Where {
    /// per profile
    went: Vec<Option<Went>>,
    /// per profile, the nearest above it
    above: Vec<Option<u32>>,
    /// files a rule knows by themselves, and where they would have gone
    single: HashMap<NodeId, (Purpose, u32, Material)>,
}

impl Where {
    /// Per profile what each material went to: what isn't sorted by itself goes with the folder it
    /// is in.
    fn all(&self) -> Vec<Option<Went>> {
        let mut went: Vec<Option<Went>> = Vec::with_capacity(self.went.len());
        for (own, above) in self.went.iter().zip(&self.above) {
            let above = || above.and_then(|a| went[a as usize]);
            went.push((*own).or_else(above));
        }
        went
    }
}

const BELOW: Below<'static> = Below {
    also: &[],
    most: FOLDERS,
    least: LEAST,
};

/// The group of each file in `node`, as [`groups`] sorts them: per node of the scan, its purpose's
/// place in [`Purpose::ALL`] + 1; 0 for folders, for what is elsewhere, and for further links to a
/// file.
pub fn purposes(nodes: &Nodes, node: NodeId, found: Option<&Found>) -> Result<Vec<u8>, StoreError> {
    // the profile each file counts in, and what it is
    const NONE: u32 = u32::MAX;
    let mut of = vec![NONE; nodes.len()];
    let (_, by) = sorted(nodes, node, 0, found, |id, owner, m| {
        if let Some(o) = of.get_mut(id as usize) {
            *o = owner << 8 | m as u32;
        }
    })?;
    let went = by.all();
    let of = of.into_par_iter().enumerate().with_min_len(1 << 16);
    let out = of.map(|(id, o)| {
        if o == NONE {
            return 0;
        }
        let single = by.single.get(&(id as NodeId)).map(|s| s.0);
        let purpose = single.or_else(|| Some(went[o as usize >> 8]?[o as usize & 0xff]));
        purpose.map_or(0, |p| p as u8 + 1)
    });
    let out = out.collect();
    Ok(out)
}

fn sorted(
    nodes: &Nodes,
    node: NodeId,
    most: usize,
    found: Option<&Found>,
    each: impl FnMut(NodeId, u32, Material),
) -> Result<(Groups, Where), StoreError> {
    let mut profiles = Profiles::walk(nodes, node, BELOW, found, each)?;
    let looks = looks(&profiles);
    let logical = profiles.list[0].all.logical();
    let whole = Rest::of(&profiles.list[0].all, logical).sum();
    // files a rule knows by themselves
    let mut out = vec![Vec::new(); PURPOSES];
    let mut single = HashMap::new();
    for f in std::mem::take(&mut profiles.large) {
        if f.node == node {
            continue;
        }
        let rule = insights::match_node(nodes, f.node, None);
        let Some(r) = rule.filter(|r| !r.inside && r.pack.is_empty()) else {
            continue;
        };
        let purpose = Purpose::of_rule(&r.rule, r.kind);
        if purpose == Purpose::of(f.material) {
            continue;
        }
        profiles.without(nodes, f);
        single.insert(f.node, (purpose, f.owner, f.material));
        let (size, bytes) = (nodes.size(f.node), nodes.alloc(f.node));
        out[purpose as usize].push(Place {
            node: f.node,
            by: By::Rule,
            kind: None,
            sure: None,
            rule: None,
            partly: false,
            bytes,
            weight: if logical { size } else { bytes },
            files: 1,
        });
    }
    let mut folders = vec![Vec::new(); looks.len()];
    for (i, p) in profiles.list.iter().enumerate() {
        if let Some(a) = p.above {
            folders[a as usize].push(i);
        }
    }
    let mut s = Sorting {
        nodes,
        found,
        profiles: &profiles,
        looks: &looks,
        logical,
        below: folders,
        out,
        went: vec![None; looks.len()],
    };
    let mut area = Area::User;
    let above: Vec<NodeId> = nodes.ancestors(node).collect();
    for &n in above.iter().rev().filter(|_| node != 0) {
        area = Area::of(nodes, n, area);
    }
    s.sort(0, area);
    let went = std::mem::take(&mut s.went);
    let (weight, bytes, files) = whole;
    let least = weight / LEAST;
    let mut list: Vec<Group> = Purpose::ALL
        .iter()
        .zip(s.out)
        .filter(|(_, places)| !places.is_empty())
        .map(|(&purpose, mut places)| {
            let all = |f: fn(&Place) -> i64| places.iter().map(f).sum::<i64>();
            let (bytes, weight) = (all(|p| p.bytes), all(|p| p.weight));
            let files = places.iter().map(|p| p.files).sum();
            places.sort_by_key(|p| (std::cmp::Reverse(p.weight), p.node));
            let named = places
                .iter()
                .take(most)
                .take_while(|p| p.weight >= least)
                .count();
            let rest = places.split_off(named);
            for p in places.iter_mut().filter(|p| p.by == By::Rule) {
                p.rule = rule_name(nodes, found, p.node);
            }
            Group {
                purpose,
                bytes,
                weight,
                files,
                places,
                more: rest.len() as u32,
                more_bytes: rest.iter().map(|p| p.bytes).sum(),
                detail: None,
            }
        })
        .collect();
    list.sort_by_key(|g| (std::cmp::Reverse(g.weight), g.purpose));
    let groups = Groups {
        bytes,
        weight,
        files,
        list,
        tree: 0,
    };
    let above = profiles.list.iter().map(|p| p.above).collect();
    let by = Where {
        went,
        above,
        single,
    };
    Ok((groups, by))
}
