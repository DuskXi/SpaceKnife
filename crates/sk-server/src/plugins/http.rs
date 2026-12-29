//! The Electron shell's way to the plugin views: its main process is another process. Only in a
//! backend started for it (`serve --plugin-views`), only for native clients (a request with an
//! `Origin` is a page's, and refused).
//!
//! | path | |
//! |---|---|
//! | `POST /sk/plugins/<plugin id>` | opens a view, with the backend's token: `{view, token, url, base}` |
//! | `GET /sk/plugins/<view>/files/<path>` | the answer to a request of the page: status, headers and body to hand on; with the view's token, as the next |
//! | `GET /sk/plugins/<view>/channel` | a WebSocket: texts for the page and from it. The view ends with it |
//! | `DELETE /sk/plugins/<view>/end?how=crashed` | the view ended by itself, and how ([`End`]) |
//! | `PUT /sk/plugin-sandbox?there=true` | whether the system keeps the pages in as well, with the backend's token |

use std::sync::Arc;

use axum::Json;
use axum::Router as HttpRouter;
use axum::body::Body;
use axum::extract::ws::{Message, WebSocket};
use axum::extract::{Path, Query, State, WebSocketUpgrade};
use axum::http::{HeaderMap, Method, StatusCode, header};
use axum::response::{IntoResponse as _, Response};
use axum::routing::{any, delete, get, post, put};
use serde::Deserialize;
use serde_json::json;
use sk_core::plugins::page::{Addresses, MAX_MESSAGE};
use tokio::sync::mpsc;

use super::{End, View};
use crate::app::Server;
use crate::util::constant_time_eq;

/// The inboxes of views whose shell has not opened its channel yet.
#[derive(Default)]
pub struct Waiting(parking_lot::Mutex<std::collections::HashMap<String, mpsc::Receiver<String>>>);

pub fn routes() -> HttpRouter<Arc<Server>> {
    HttpRouter::new()
        .route("/sk/plugins/{id}", post(open))
        .route("/sk/plugins/{id}/end", delete(end))
        .route("/sk/plugins/{id}/channel", get(channel))
        .route("/sk/plugins/{id}/files/{*path}", any(file))
        .route("/sk/plugin-sandbox", put(sandbox))
}

fn refused() -> Response {
    StatusCode::FORBIDDEN.into_response()
}

/// Whether a request is a native client's with this token.
fn carries(headers: &HeaderMap, token: &str) -> bool {
    let sent = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "));
    !headers.contains_key(header::ORIGIN)
        && sent.is_some_and(|s| constant_time_eq(s.as_bytes(), token.as_bytes()))
}

fn view_of(server: &Server, headers: &HeaderMap, view: &str) -> Option<Arc<View>> {
    server
        .plugin_host
        .get(view)
        .filter(|v| carries(headers, &v.token))
}

async fn open(
    State(server): State<Arc<Server>>,
    Path(plugin): Path<String>,
    headers: HeaderMap,
) -> Response {
    if !carries(&headers, &server.config.token) {
        return refused();
    }
    let s = server.clone();
    let opened =
        crate::compute::blocking(move || s.plugin_host.open(&s, &plugin, Addresses::Scheme)).await;
    match opened {
        Ok(Ok(o)) => {
            let v = &o.view;
            let answer =
                json!({"view": v.id, "token": v.token, "url": v.page.url(), "base": v.page.base()});
            server.plugin_waiting.0.lock().insert(v.id.clone(), o.inbox);
            Json(answer).into_response()
        }
        Ok(Err(e)) => (StatusCode::CONFLICT, e.message).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

async fn file(
    State(server): State<Arc<Server>>,
    Path((view, path)): Path<(String, String)>,
    method: Method,
    headers: HeaderMap,
) -> Response {
    let Some(v) = view_of(&server, &headers, &view) else {
        return refused();
    };
    // axum decoded the path once; the page's own rules decode what is left of an odd one
    let a = v.page.answer(method.as_str(), &path);
    if a.status == 404 {
        server.plugin_host.missing(&server, &view, &path);
    }
    let mut r = Response::builder().status(a.status);
    for (k, val) in &a.headers {
        r = r.header(*k, val);
    }
    r.body(Body::from(a.body.to_vec()))
        .unwrap_or_else(|_| refused())
}

#[derive(Deserialize)]
struct How {
    how: End,
}

async fn end(
    State(server): State<Arc<Server>>,
    Path(view): Path<String>,
    Query(q): Query<How>,
    headers: HeaderMap,
) -> Response {
    if view_of(&server, &headers, &view).is_none() {
        return refused();
    }
    server.plugin_waiting.0.lock().remove(&view);
    server.plugin_host.end(&server, &view, q.how);
    StatusCode::NO_CONTENT.into_response()
}

#[derive(Deserialize)]
struct There {
    there: bool,
}

async fn sandbox(
    State(server): State<Arc<Server>>,
    Query(q): Query<There>,
    headers: HeaderMap,
) -> Response {
    if !carries(&headers, &server.config.token) {
        return refused();
    }
    server.plugin_host.set_sandbox(&server, q.there);
    StatusCode::NO_CONTENT.into_response()
}

async fn channel(
    State(server): State<Arc<Server>>,
    Path(view): Path<String>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Response {
    if view_of(&server, &headers, &view).is_none() {
        return refused();
    }
    // once: a second one would share the plugin's messages
    let Some(inbox) = server.plugin_waiting.0.lock().remove(&view) else {
        return refused();
    };
    upgrade
        .max_message_size(MAX_MESSAGE + 1024)
        .on_upgrade(move |socket| carry(server, view, socket, inbox))
}

async fn carry(
    server: Arc<Server>,
    view: String,
    mut socket: WebSocket,
    mut inbox: mpsc::Receiver<String>,
) {
    loop {
        tokio::select! {
            out = inbox.recv() => match out {
                Some(text) => if socket.send(Message::Text(text.into())).await.is_err() { break },
                None => break, // the view has to go
            },
            got = socket.recv() => match got {
                Some(Ok(Message::Text(text))) => server.plugin_host.receive(&server, &view, &text),
                Some(Ok(Message::Close(_)) | Err(_)) | None => break,
                Some(Ok(_)) => {}
            },
        }
    }
    server.plugin_host.end(&server, &view, End::Closed);
    let _ = socket.send(Message::Close(None)).await;
}
