//! `ctx.kv`, `ctx.db`, `ctx.kvs`, `ctx.dbs`, `ctx.channels`, `ctx.jobs` and `ctx.files`.

use super::Ctx;
use crate::js::Value;
use crate::{Error, Result};
use std::sync::Arc;

impl Ctx {
    /// The error of a store or the like that the app does not have, or that did not cross.
    fn absent(&self, what: &str, why: impl FnOnce() -> String) -> Error {
        if self.crossing.is_some() { crate::endpoint::elsewhere(what) } else { crate::other(why()) }
    }
    fn kv_store(&self) -> Result<&Arc<dyn crate::data::KvStore>> {
        self.kv.as_ref().ok_or_else(|| self.absent("ctx.kv", || "ctx.kv is not configured".into()))
    }
    fn database(&self) -> Result<&Arc<dyn crate::data::Database>> {
        self.db.as_ref().ok_or_else(|| {
            self.absent("ctx.db", || {
                "ctx.db is not configured: set `data.db` in fyrqo.config.ts, or give the app a database".into()
            })
        })
    }
    /// The calls of `ctx.kv` and `ctx.db`, for the JavaScript beside the program.
    pub(crate) fn kv_calls(&self) -> Result<crate::data::KvCalls<'_>> {
        Ok(crate::data::KvCalls(self.kv_store()?.as_ref()))
    }
    pub(crate) fn db_calls(&self) -> Result<crate::data::DbCalls<'_>> {
        Ok(crate::data::DbCalls(self.database()?.as_ref()))
    }
    /// `await ctx.kv.get(key)`: the value, or `null`.
    pub async fn kv_get(&self, key: &Value) -> Result<Value> {
        crate::data::KvCalls(self.kv_store()?.as_ref()).get(key).await
    }
    /// `await ctx.kv.set(key, value, { ttl })`.
    pub async fn kv_set(&self, key: &Value, value: &Value, options: &Value) -> Result<Value> {
        crate::data::KvCalls(self.kv_store()?.as_ref()).set(key, value, options).await
    }
    /// `await ctx.kv.delete(key)`.
    pub async fn kv_delete(&self, key: &Value) -> Result<Value> {
        crate::data::KvCalls(self.kv_store()?.as_ref()).delete(key).await
    }
    /// `await ctx.db.query(sql, params)`: rows.
    pub async fn db_query(&self, sql: &Value, params: &Value) -> Result<Value> {
        crate::data::DbCalls(self.database()?.as_ref()).query(sql, params).await
    }
    /// `await ctx.db.run(sql, params)`: `{ changes, lastInsertRowid }`.
    pub async fn db_run(&self, sql: &Value, params: &Value) -> Result<Value> {
        crate::data::DbCalls(self.database()?.as_ref()).run(sql, params).await
    }
    /// `await ctx.db.batch(statements)`: atomic; one `{ changes, lastInsertRowid, rows }` per statement.
    pub async fn db_batch(&self, statements: &Value) -> Result<Value> {
        crate::data::DbCalls(self.database()?.as_ref()).batch(statements).await
    }
    /// `ctx.db.dialect`: `sqlite` for the built-in drivers, or `undefined`.
    pub fn db_dialect(&self) -> Result<Value> {
        Ok(crate::data::DbCalls(self.database()?.as_ref()).dialect())
    }
    /// `ctx.kvs.<name>`: a named KV store (`data.kvs`).
    pub fn kvs(&self, name: &str) -> Result<crate::data::KvCalls<'_>> {
        self.named.kvs.get(name).map(|kv| crate::data::KvCalls(kv.as_ref())).ok_or_else(|| {
            self.absent("ctx.kvs", || format!("ctx.kvs.{name} is not configured: set `data.kvs.{name}`"))
        })
    }
    /// `ctx.dbs.<name>`: a named database (`data.dbs`).
    pub fn dbs(&self, name: &str) -> Result<crate::data::DbCalls<'_>> {
        self.named.dbs.get(name).map(|db| crate::data::DbCalls(db.as_ref())).ok_or_else(|| {
            self.absent("ctx.dbs", || format!("ctx.dbs.{name} is not configured: set `data.dbs.{name}`"))
        })
    }
    /// `ctx.channels.<name>`: sends to the channel's connections from anywhere on the server.
    pub fn channel(&self, name: &str) -> Result<crate::realtime::Sender> {
        if self.crossing.is_some() {
            return Err(crate::endpoint::elsewhere("ctx.channels"));
        }
        crate::realtime::Sender::of(self.channels.as_ref(), name, &*self.platform)
    }
    fn jobs_of(&self) -> Result<&Arc<crate::jobs::Jobs>> {
        self.jobs.as_ref().ok_or_else(|| {
            self.absent("ctx.jobs", || "[fyrqo] ctx.jobs: this app has no jobs (a module in src/jobs/)".into())
        })
    }
    /// `await ctx.jobs.send(name, payload, { delay, key })`: the job's id.
    pub async fn jobs_send(&self, name: &Value, payload: &Value, options: &Value) -> Result<Value> {
        let id = self
            .jobs_of()?
            .send(&self.platform, Some(self.request_id()), &name.to_js_string(), payload, options)
            .await?;
        Ok(Value::str(id))
    }
    /// `await ctx.jobs.failed(limit)`: the dead letters, newest first.
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    pub async fn jobs_failed(&self, limit: &Value) -> Result<Value> {
        let limit = match limit {
            Value::Number(n) if *n >= 0.0 => *n as usize,
            _ => usize::try_from(crate::defaults::JOBS_FAILED_LIST).unwrap_or(100),
        };
        crate::jobs::in_time(&self.platform, Box::pin(self.jobs_of()?.failed(limit))).await
    }
    /// `await ctx.jobs.retry(id)`: whether a dead letter with that id was queued again.
    pub async fn jobs_retry(&self, id: &Value) -> Result<Value> {
        Ok(Value::Bool(self.jobs_of()?.retry(&self.platform, &id.to_js_string()).await?))
    }
    fn file_store(&self) -> Result<&Arc<dyn crate::data::FileStore>> {
        self.files.as_ref().ok_or_else(|| {
            self.absent("ctx.files", || "ctx.files is not configured: set `data.files` in fyrqo.config.ts".into())
        })
    }
    /// `await (await ctx.files.get(key))?.text()`: the body, or `None`.
    pub async fn files_text(&self, key: &Value) -> Result<Option<String>> {
        let key = key.to_js_string();
        self.file_store()?.get_text(crate::data::safe_key(&key)?).await
    }
    /// `await ctx.files.put(key, text, { type })`.
    pub async fn files_put(&self, key: &Value, body: &Value, options: &Value) -> Result<Value> {
        let key = key.to_js_string();
        let content_type = match options.get("type") {
            Value::Undefined | Value::Null => None,
            t => Some(t.to_js_string()),
        };
        self.file_store()?.put(crate::data::safe_key(&key)?, &body.to_js_string(), content_type.as_deref()).await?;
        Ok(Value::Undefined)
    }
    /// `await ctx.files.delete(key)`.
    pub async fn files_delete(&self, key: &Value) -> Result<Value> {
        let key = key.to_js_string();
        self.file_store()?.delete(crate::data::safe_key(&key)?).await?;
        Ok(Value::Undefined)
    }
    /// `await ctx.files.list(prefix)`: sorted keys.
    pub async fn files_list(&self, prefix: &Value) -> Result<Value> {
        let prefix = if matches!(prefix, Value::Undefined) { String::new() } else { prefix.to_js_string() };
        let keys = self.file_store()?.list(&prefix).await?;
        Ok(Value::array(keys.into_iter().map(Value::str).collect()))
    }
}
