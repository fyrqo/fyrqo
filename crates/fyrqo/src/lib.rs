//! # Fyrqo for Rust
//!
//! The Rust runtime of [Fyrqo](https://www.fyrqo.com): routing, loaders, actions, API routes,
//! hooks, error pages, server rendering with streaming, islands and the response cache — the same behaviour
//! and the same HTML as the TypeScript runtime, with no JavaScript engine.
//!
//! An app is a WinterTC-style fetch handler: [`App::fetch`] takes an `http::Request` and the
//! [`Platform`] it runs on. `fyrqo-server` hosts it natively, `fyrqo-worker` on Cloudflare.
// On wasm32 (single-threaded) the shared types hold non-Send JS values.
#![cfg_attr(target_arch = "wasm32", allow(clippy::arc_with_non_send_sync))]

// First: its `println!` and `eprintln!` are the ones every module below uses.
#[macro_use]
pub mod log;

pub mod answers;
pub mod api_rules;
pub mod app;
mod background;
pub mod beside;
pub mod body;
pub mod bridge;
pub mod builtins;
pub mod cache;
#[cfg(feature = "cache")]
pub mod cdn;
pub mod codec;
pub mod console;
#[cfg(feature = "cors")]
pub mod cors;
pub mod ctx;
pub mod data;
pub mod defaults;
pub mod download;
#[doc(hidden)]
pub mod endpoint;
pub mod error;
pub mod fetch;
pub mod fmt;
pub mod headers;
pub mod hook_bridge;
pub mod html;
pub mod http_rules;
pub mod i18n;
pub mod idempotency;
pub mod image;
#[cfg(feature = "security-headers")]
pub mod inventory;
pub mod jobs;
pub mod js;
pub mod multipart;
#[doc(hidden)]
pub mod near;
pub mod options;
mod own_error;
pub mod paths;
pub mod platform;
pub mod plugin;
pub mod program;
pub mod pubsub;
pub mod random;
#[cfg(feature = "rate-limit")]
pub mod rate_limit;
pub mod realtime;
#[cfg(feature = "renderer")]
pub mod render;
pub mod response;
pub mod router;
pub mod rpc;
pub mod rules;
pub mod schema;
pub mod serial;
pub mod session;
pub mod spec;
pub mod stack;
pub mod store;
pub mod timing;
pub mod trace;
pub mod types;
pub mod url;
mod visitor;
#[doc(hidden)]
pub mod wasm;
#[doc(hidden)]
pub mod wasm_call;
pub mod webhooks;

pub use app::{App, AppBuilder, Boundary, EndpointModule, Fallback, LayoutModule, Next, PageModule, Route};
pub use body::Body;
pub use cache::Revalidate;
pub use ctx::{Ctx, Services};
pub use error::{Error, Result, error, not_found, other, redirect};
#[doc(hidden)]
pub use fyrqo_macros::bindings as __bindings;
/// `#[fyrqo::export]`: call this function from TypeScript (see `fyrqo-macros`).
/// `#[derive(fyrqo::Data)]`: the exact TypeScript type and JSON Schema of a type.
/// `#[fyrqo::api(GET, "/items/[id]")]` publishes a validated HTTP endpoint.
pub use fyrqo_macros::{Data, after, api, before, codec, export, plugin, queue, routes, scheduled};
pub use http::{self, Method, StatusCode};
pub use js::Value;
pub use options::{AppOptions, ClientManifest};
pub use platform::{Platform, TestPlatform};
pub use plugin::{Plugin, RunningApp};
#[cfg(feature = "renderer")]
pub use render::Render;
/// Without HTML support, layout hooks still share their ordinary signatures. No render context can be constructed.
#[cfg(not(feature = "renderer"))]
#[derive(Clone)]
pub enum Render {}
pub use response::{html, json, json_status, text};
#[doc(hidden)]
pub use serde;
pub use serde_json;
pub use types::Data;
pub use url::Url;

pub type Request = http::Request<Body>;
pub type Response = http::Response<Body>;

/// `Send` on native targets; nothing on wasm32 (Workers futures are single-threaded).
#[cfg(not(target_arch = "wasm32"))]
pub trait MaybeSend: Send {}
#[cfg(not(target_arch = "wasm32"))]
impl<T: Send + ?Sized> MaybeSend for T {}
#[cfg(target_arch = "wasm32")]
pub trait MaybeSend {}
#[cfg(target_arch = "wasm32")]
impl<T: ?Sized> MaybeSend for T {}

#[cfg(not(target_arch = "wasm32"))]
pub trait MaybeSync: Sync {}
#[cfg(not(target_arch = "wasm32"))]
impl<T: Sync + ?Sized> MaybeSync for T {}
#[cfg(target_arch = "wasm32")]
pub trait MaybeSync {}
#[cfg(target_arch = "wasm32")]
impl<T: ?Sized> MaybeSync for T {}

#[cfg(not(target_arch = "wasm32"))]
pub type BoxFuture<'a, T> = std::pin::Pin<Box<dyn std::future::Future<Output = T> + Send + 'a>>;
#[cfg(target_arch = "wasm32")]
pub type BoxFuture<'a, T> = std::pin::Pin<Box<dyn std::future::Future<Output = T> + 'a>>;

/// `defer(future)` in a loader: the page streams without waiting for it.
pub fn defer<F, T>(future: F) -> Value
where
    F: std::future::Future<Output = Result<T>> + MaybeSend + 'static,
    T: serde::Serialize,
{
    Value::Promise(js::Promise::new(
        async move { future.await.map(|t| Value::from_serde(&t)).map_err(|e| e.to_string()) },
    ))
}
