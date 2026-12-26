//! What the app gives each of its requests.

use std::sync::Arc;

/// The app's stores and hooks, as each request has them.
#[derive(Clone)]
pub struct Services {
    /// `app.cdn`: where `revalidate_tag` purges the CDN's copies too.
    pub(crate) cdn: Option<Arc<crate::spec::CdnOptions>>,
    /// The page cache, for `revalidatePath()` in endpoints and actions.
    pub store: Option<Arc<dyn crate::cache::CacheStore>>,
    /// The app's renders on their way into `store`: `revalidate_path` takes the page's out.
    pub(crate) regenerating: Option<crate::app::Regenerating>,
    /// The app's tags of cached keys and its build's copies: what `revalidate_path` and `revalidate_tag` drop.
    pub(crate) cache_index: Option<crate::cache::Index>,
    /// `ctx.kv`.
    pub kv: Option<Arc<dyn crate::data::KvStore>>,
    /// `ctx.db`.
    pub db: Option<Arc<dyn crate::data::Database>>,
    /// `ctx.files`.
    pub files: Option<Arc<dyn crate::data::FileStore>>,
    /// `ctx.kvs` and `ctx.dbs`: the named stores.
    pub named: Arc<crate::data::Named>,
    /// `ctx.jobs` (`src/jobs`).
    pub jobs: Option<Arc<crate::jobs::Jobs>>,
    /// `ctx.channels` (`src/channels`).
    pub channels: Option<crate::realtime::Channels>,
    /// `audit` from hooks: where `ctx.audit` events go; without it, one JSON line on stdout.
    pub(crate) audit_sink: Option<crate::app::AuditFn>,
    /// `handleError` from hooks: where a failure of deferred work (`ctx.defer`) is reported.
    pub(crate) on_error: Option<crate::jobs::JobFn>,
    /// `app.deferMaxTasks`: deferred tasks running at once per instance; past it, `defer` awaits its task.
    pub(crate) defer_max: usize,
}

impl Default for Services {
    fn default() -> Services {
        Services {
            cdn: None,
            store: None,
            regenerating: None,
            cache_index: None,
            kv: None,
            db: None,
            files: None,
            named: Arc::default(),
            jobs: None,
            channels: None,
            audit_sink: None,
            on_error: None,
            defer_max: usize::try_from(crate::defaults::BACKGROUND_MAX_TASKS).unwrap_or(usize::MAX),
        }
    }
}

/// The services of a request that no app has: none.
pub(super) fn none() -> Arc<Services> {
    static EMPTY: std::sync::LazyLock<crate::near::Near<Services>> =
        std::sync::LazyLock::new(|| crate::near::Near::new(Services::default()));
    EMPTY.get().clone()
}
