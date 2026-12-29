//! What files are, told from their first and last bytes (docs/identify.md). Conclusions only: no
//! byte of a file is ever part of an answer.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::macros::str_enum;
use crate::settings::SettingValue;
use crate::validate::{self as v, ParamsError, Validate, ValidationResult};

/// Most files of one `identify.files` request.
pub const IDENTIFY_MAX: usize = 500;

/// The files to look at: nodes of a scan, absolute paths, or both. Of each at most 4 KB are read
/// from each end, and up to 64 KB more for the details of a few formats; ask only for what the user
/// asked for.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct IdentifyParams {
    /// The scan `nodes` are of
    #[serde(default)]
    pub scan_id: Option<String>,
    #[serde(default)]
    pub nodes: Vec<u32>,
    #[serde(default)]
    pub paths: Vec<String>,
}

impl Validate for IdentifyParams {
    fn validate(&self) -> ValidationResult {
        if let Some(id) = &self.scan_id {
            v::str_len("scan_id", id, 1, 64)?;
        } else if !self.nodes.is_empty() {
            return Err(ParamsError::new(
                "scan_id",
                "value_error",
                "nodes need the scan's id",
            ));
        }
        v::list_len("nodes", &self.nodes, 0, IDENTIFY_MAX)?;
        v::list_len("paths", &self.paths, 0, IDENTIFY_MAX)?;
        let all = self.nodes.len() + self.paths.len();
        if !(1..=IDENTIFY_MAX).contains(&all) {
            return Err(ParamsError::new(
                "paths",
                "value_error",
                format!("1 to {IDENTIFY_MAX} files at a time"),
            ));
        }
        Ok(())
    }
}

str_enum! {
    /// `ok`: looked at; `empty`: no contents; the others were not read: `missing`, `denied` (no
    /// access), `busy` (another program keeps it to itself), `online` (its contents are not on this
    /// computer: reading would download them), `not_file` (a folder, a link, a pipe, a device),
    /// `error`.
    pub enum IdentifyState {
        Ok = "ok",
        Empty = "empty",
        Missing = "missing",
        Denied = "denied",
        Busy = "busy",
        Online = "online",
        NotFile = "not_file",
        Error = "error",
    }
}

str_enum! {
    /// What the answer rests on: marks of the format in the contents, Magika's model, only that
    /// the contents are text, or the extension alone.
    pub enum IdentifyBasis {
        Signature = "signature",
        Model = "model",
        Text = "text",
        Extension = "extension",
    }
}

str_enum! {
    /// How the extension goes with the contents. `none`: there is none; `unknown`: it is not one
    /// SpaceKnife knows; `unchecked`: the contents do not tell enough.
    pub enum ExtensionMatch {
        None = "none",
        Unknown = "unknown",
        Agrees = "agrees",
        Differs = "differs",
        Unchecked = "unchecked",
    }
}

str_enum! {
    pub enum Sureness {
        High = "high",
        Medium = "medium",
        Low = "low",
    }
}

/// A fact from the file's header: a number, yes or no, or a word out of a list SpaceKnife has.
/// Nothing written in the file is ever in here.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct IdentifyDetail {
    /// Stable, for rules and programs ("model.quantization"); docs/identify.md lists them
    pub key: String,
    /// Times as seconds since 1970, as the file has them
    pub value: SettingValue,
    /// What it is ("量化"), ready to show
    pub label: String,
    /// The value, ready to show
    pub shown: String,
}

/// Something written in the file by whoever made it: a title, a camera, a disk's label. Show it as
/// plain text, as the file's own words. It must not go to a plugin or an AI assistant: a file could
/// carry instructions to it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct IdentifyText {
    pub key: String,
    pub label: String,
    /// One line, at most 120 characters, without control characters
    pub text: String,
}

/// What one file looks like.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct IdentifiedFile {
    pub path: String,
    /// Its node, when it was asked for by node
    #[serde(default)]
    pub node: Option<u32>,
    pub state: IdentifyState,
    /// The conclusion in a sentence, or why there is none; ready to show
    pub text: String,
    /// Id of the type ("pebin"); None: neither contents nor extension tell
    #[serde(default)]
    pub kind: Option<String>,
    /// Its name ("Windows 程序"); empty without a type
    #[serde(default)]
    pub name: String,
    /// The file class the type belongs to; `other` without a type
    pub class_id: String,
    #[serde(default)]
    pub basis: Option<IdentifyBasis>,
    /// 0 to 1; never a promise
    #[serde(default)]
    pub confidence: f64,
    #[serde(default)]
    pub sure: Option<Sureness>,
    /// The file's extension, lower case, without the dot
    #[serde(default)]
    pub extension: String,
    /// What files with this extension usually are ("PDF 文档"); empty when not known
    #[serde(default)]
    pub extension_name: String,
    pub extension_match: ExtensionMatch,
    /// The most telling facts from its header
    #[serde(default)]
    pub details: Vec<IdentifyDetail>,
    /// What is written in it, for the user only
    #[serde(default)]
    pub texts: Vec<IdentifyText>,
}

/// In the order asked for: the nodes, then the paths.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct IdentifyResult {
    pub files: Vec<IdentifiedFile>,
}
