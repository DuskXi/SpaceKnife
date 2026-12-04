//! System-level methods: info, ping, shutdown.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::base::DateTime;
use crate::session::ServerInfo;
use crate::validate::{self as v, Validate, ValidationResult};

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PingParams {
    #[serde(default)]
    pub payload: Option<String>,
}

impl Validate for PingParams {
    fn validate(&self) -> ValidationResult {
        v::opt_str_len("payload", &self.payload, 0, 1024)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PingResult {
    #[serde(default)]
    pub payload: Option<String>,
    pub server_time: DateTime,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct PlatformInfo {
    pub system: String,
    pub release: String,
    pub machine: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct SystemInfo {
    pub server: ServerInfo,
    pub pid: i64,
    pub started_at: DateTime,
    pub platform: PlatformInfo,
    pub sessions: i64,
    /// macOS: whether SpaceKnife has Full Disk Access (no consent prompt per protected place); None elsewhere or when it cannot be told
    #[serde(default)]
    pub full_disk_access: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct ShutdownResult {
    pub accepted: bool,
}

/// The app's MCP server for AI assistants (setting `advanced.mcp_enabled`; docs/mcp.md).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct McpStatus {
    /// The setting is on (and this backend serves MCP: not `spaceknife-cli mcp`'s own)
    pub enabled: bool,
    /// Listening now
    pub running: bool,
    /// `http://127.0.0.1:<port>/mcp` (also when not running: what an assistant is given)
    pub url: String,
    pub port: u16,
    /// Why it is not running although enabled (the port is taken …); empty otherwise
    pub error: String,
    /// This program as an assistant starts it for `spaceknife-cli mcp` (stdio); empty when there
    /// is none next to the app
    pub cli: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct McpTokenParams {
    /// Make a new token first (assistants given the old one are refused from now on)
    #[serde(default)]
    pub regenerate: bool,
}

impl Validate for McpTokenParams {
    fn validate(&self) -> ValidationResult {
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct McpToken {
    /// What an assistant sends as `Authorization: Bearer <token>`
    pub token: String,
}
