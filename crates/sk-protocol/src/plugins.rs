//! Plugins (docs/plugins.md): what is installed, what one asks for, the user's switches.

use std::collections::BTreeMap;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::macros::str_enum;
use crate::validate::{self as v, Validate, ValidationResult};

str_enum! {
    pub enum PluginSourceKind {
        /// a folder or `.skplugin` file on this computer
        File = "file",
        Official = "official",
        /// a third party's, in the signed catalog
        Listed = "listed",
        /// a repository address the user typed
        Repository = "repository",
    }
}

str_enum! {
    pub enum PluginState {
        Good = "good",
        /// not for this program, version or system
        Unfit = "unfit",
        /// not the files the user agreed to
        Changed = "changed",
        /// gone or unreadable
        Broken = "broken",
    }
}

str_enum! {
    pub enum PluginNoticeKind {
        See = "see",
        Send = "send",
        Do = "do",
        Content = "content",
        Risk = "risk",
        Source = "source",
    }
}

str_enum! {
    pub enum PluginFileChange {
        Added = "added",
        Removed = "removed",
        Changed = "changed",
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginSource {
    pub kind: PluginSourceKind,
    /// A repository's address, the plugin's folder in it, the release's tag and the commit
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub tag: String,
    #[serde(default)]
    pub commit: String,
    /// The commit was confirmed with the repository's own host
    #[serde(default)]
    pub verified: bool,
}

/// A line of what the program says about a plugin (docs/plugins.md, section 9).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginNotice {
    pub kind: PluginNoticeKind,
    pub text: String,
    /// Said after `text`, stressed; "" for nothing
    #[serde(default)]
    pub strong: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginPermission {
    /// `scan.read`, `net` …
    pub name: String,
    pub title: String,
    /// What it lets a plugin do, in the program's words
    pub what: String,
    /// Why, in the author's words
    pub why: String,
    pub allowed: bool,
    /// The version it replaces did not ask for it
    #[serde(default)]
    pub new: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginChangedFile {
    pub change: PluginFileChange,
    pub path: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginInfo {
    pub id: String,
    /// The plugin's own words, in the interface language where it has them
    pub name: String,
    pub description: String,
    pub version: String,
    pub author: String,
    pub license: String,
    pub homepage: String,
    /// A `data:` address of its icon; "" for none
    pub icon: String,
    pub source: PluginSource,
    /// It has a page of its own; else it is an extension pack
    pub code: bool,
    /// What it brings («12 条清理规则、类别配色»); "" for nothing
    pub contents: String,
    pub permissions: Vec<PluginPermission>,
    pub notices: Vec<PluginNotice>,
    /// Paths are given to it with the user's folder as `~`
    pub hide_home: bool,
    pub files: i64,
    pub bytes: i64,
    // of an installed one
    pub enabled: bool,
    pub state: PluginState,
    /// Why it can't be used; "" when it can
    pub problem: String,
    /// `state` changed: which files, as far as that is known
    pub changed_files: Vec<PluginChangedFile>,
    /// Unix seconds
    pub installed_at: i64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginList {
    /// The switch over all plugins (`plugins.enabled`)
    pub enabled: bool,
    /// Why plugins with code can't run here; "" when they can
    pub no_code: String,
    pub plugins: Vec<PluginInfo>,
    /// Why the list can't be read; "" when it can
    pub problem: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginInspectParams {
    /// A folder or `.skplugin` file
    #[serde(default)]
    pub path: String,
    /// Or an installed plugin whose files were changed, to agree to them as they are
    #[serde(default)]
    pub id: String,
}

impl Validate for PluginInspectParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("path", &self.path, 0, 4096)?;
        v::str_len("id", &self.id, 0, 60)
    }
}

/// What installing would replace.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginReplaces {
    pub version: String,
    pub source: PluginSource,
    /// The same source: its data and keys go on
    pub same_source: bool,
    /// Whether it is the same author's isn't known: ask whether to go on with the data and keys
    pub ask_data: bool,
}

/// A plugin that was looked at; `plugin.install` installs exactly this.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginPreview {
    pub preview_id: String,
    pub plugin: PluginInfo,
    #[serde(default)]
    pub replaces: Option<PluginReplaces>,
    /// Why it can't be installed; empty: it can
    pub problems: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginInstallParams {
    pub preview_id: String,
    /// Permission name → allowed; one that isn't named is not allowed
    #[serde(default)]
    pub permissions: BTreeMap<String, bool>,
    #[serde(default = "crate::base::yes")]
    pub hide_home: bool,
    /// Where `ask_data`: go on with the data and keys of the one it replaces
    #[serde(default)]
    pub keep_data: bool,
}

impl Validate for PluginInstallParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("preview_id", &self.preview_id, 1, 64)?;
        for name in self.permissions.keys() {
            v::str_len("permissions", name, 1, 40)?;
        }
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginEnableParams {
    pub id: String,
    pub enabled: bool,
}

impl Validate for PluginEnableParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("id", &self.id, 1, 60)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginPermissionParams {
    pub id: String,
    /// `scan.read`, `net` …
    pub permission: String,
    pub allowed: bool,
}

impl Validate for PluginPermissionParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("id", &self.id, 1, 60)?;
        v::str_len("permission", &self.permission, 1, 40)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginHideHomeParams {
    pub id: String,
    pub hide_home: bool,
}

impl Validate for PluginHideHomeParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("id", &self.id, 1, 60)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginUninstallParams {
    pub id: String,
    /// Leave what it stored
    #[serde(default)]
    pub keep_data: bool,
}

impl Validate for PluginUninstallParams {
    fn validate(&self) -> ValidationResult {
        v::str_len("id", &self.id, 1, 60)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PluginsEvent {
    /// The switch over all plugins
    pub enabled: bool,
}
