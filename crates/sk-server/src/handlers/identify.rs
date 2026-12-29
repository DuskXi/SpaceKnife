//! identify.files: what files are, from their contents (docs/identify.md).

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use sk_core::identify::{Item, Pace, identify};
use sk_protocol::identify::IdentifyResult;
use sk_protocol::methods::IdentifyFiles;

use crate::rpc::{Router, RpcError};
use crate::topics::TopicRegistry;

/// One request at a time reads files, whoever asks; the others wait.
static TURN: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

/// Stops the reading when the request is gone: cancelled, or its connection closed.
struct Stop(Arc<AtomicBool>);

impl Drop for Stop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

pub fn install(r: &mut Router, _t: &mut TopicRegistry) {
    r.add::<IdentifyFiles, _, _>(|call, p| async move {
        let scan = match &p.scan_id {
            Some(id) => Some(call.server.scans.get(id)?),
            None => None,
        };
        if let Some(h) = &scan {
            for &n in &p.nodes {
                h.check_node(n)?;
            }
        }
        let _turn = TURN
            .acquire()
            .await
            .map_err(|_| RpcError::internal("identify is closed"))?;
        let stop = Stop(Arc::default());
        let stopped = stop.0.clone();
        let io = call.server.scans.io.clone();
        let files = crate::compute::blocking(move || {
            let mut items = Vec::with_capacity(p.nodes.len() + p.paths.len());
            if let Some(h) = &scan {
                let nodes = h.store.read();
                items.extend(p.nodes.iter().map(|&n| Item {
                    path: nodes.path(n),
                    node: Some(n),
                    here: sk_core::cloud::contents_here(nodes.flags(n)),
                }));
            }
            items.extend(p.paths.iter().map(Item::path));
            let cancelled = || stopped.load(Ordering::Relaxed);
            identify(
                &items,
                &Pace {
                    io: io.running().then_some(&*io),
                    cancelled: Some(&cancelled),
                    done: None,
                },
            )
        })
        .await?
        .ok_or_else(RpcError::cancelled)?;
        Ok(IdentifyResult { files })
    });
}
