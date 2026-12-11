//! `spaceknife-cli mcp`: SpaceKnife as an MCP server for AI assistants, over stdio (docs/mcp.md).
//!
//! An assistant (Claude Desktop, Claude Code, Cursor, VS Code …) starts it as a program; the
//! protocol runs on stdin and stdout, logs go to stderr. It runs a backend of its own on a loopback
//! port nobody else is told about (as `spaceknife-cli scan` scans without one: the same scanner,
//! settings, snapshots and insight rules as the app), and ends when the assistant closes stdin.

use clap::Args;

use crate::mcp::{Mode, SpaceKnifeMcp};
use crate::{ServeOptions, Tuning};

#[derive(Debug, Args)]
pub struct McpArgs {
    /// Log level of what goes to stderr (stdout carries the protocol): ERROR, WARN, INFO, DEBUG.
    #[arg(long, default_value = "WARN")]
    pub log_level: String,
}

/// Runs until the assistant closes stdin; returns the exit code.
pub fn mcp(args: McpArgs) -> i32 {
    // a portable copy's data folder, as the app and headless mode use it: its settings and
    // snapshots, and nothing written to the user's folders
    super::headless::prepare_home();
    super::serve::init_logging(&args.log_level, "plain");
    let rt = match tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .thread_name("sk-mcp")
        .build()
    {
        Ok(rt) => rt,
        Err(e) => {
            super::eprint_line(&format!("Error: {e}"));
            return 1;
        }
    };
    match rt.block_on(run()) {
        Ok(()) => 0,
        Err(e) => {
            super::eprint_line(&format!("Error: {e}"));
            1
        }
    }
}

async fn run() -> anyhow::Result<()> {
    use rmcp::ServiceExt as _;
    // a loopback port and a fresh token: nobody but this process is told either
    let opts = ServeOptions::default();
    let tuning = Tuning {
        update_checks: false,
        // the app's MCP server is the app's: this backend only answers this assistant
        mcp_server: false,
        ..Tuning::default()
    };
    let backend = crate::start_with(opts, tuning).await?;
    let service = SpaceKnifeMcp::new(backend.server.clone(), Mode::Cli);
    let running = service
        .clone()
        .serve(rmcp::transport::stdio())
        .await
        .map_err(|e| anyhow::anyhow!("MCP: {e}"))?;
    let _ = running.waiting().await;
    service.close();
    backend.shutdown();
    backend.wait().await;
    Ok(())
}
