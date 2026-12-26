//! What a handler in JavaScript asks of the program, and does to its request (`packages/fyrqo/src/serve/
//! beside-context.ts`): the functions of [`Ctx`] that compiled code calls. The stores, the session and the channels
//! are the program's alone.

use crate::js::Fault;
use crate::{Ctx, Error, Result, Value};
use std::sync::Arc;

/// Something of the app's, and what it gives.
pub(super) async fn ask(ctx: Arc<Ctx>, what: String, args: Vec<Value>) -> Result<Value> {
    let arg = |i: usize| args.get(i).unwrap_or(&Value::Undefined);
    let text = |i: usize| arg(i).to_js_string();
    // The name of a store comes first: `undefined` for `ctx.kv` and `ctx.db`.
    let named = || matches!(arg(0), Value::String(_)).then(|| text(0));
    if let Some(call) = what.strip_prefix("kv.") {
        return match named() {
            Some(name) => kv(ctx.kvs(&name)?, call, arg(1), arg(2), arg(3)).await,
            None => kv(ctx.kv_calls()?, call, arg(1), arg(2), arg(3)).await,
        };
    }
    if let Some(call) = what.strip_prefix("db.") {
        let db = match named() {
            Some(name) => ctx.dbs(&name)?,
            None => ctx.db_calls()?,
        };
        return match call {
            "query" => db.query(arg(1), arg(2)).await,
            "run" => db.run(arg(1), arg(2)).await,
            "batch" => db.batch(arg(1)).await,
            _ => Err(unknown(&what)),
        };
    }
    match what.as_str() {
        "jobs.send" => ctx.jobs_send(arg(0), arg(1), arg(2)).await,
        "jobs.failed" => ctx.jobs_failed(arg(0)).await,
        "jobs.retry" => ctx.jobs_retry(arg(0)).await,
        "files.text" => Ok(ctx.files_text(arg(0)).await?.map_or(Value::Null, Value::from)),
        "files.put" => ctx.files_put(arg(0), arg(1), arg(2)).await,
        "files.delete" => ctx.files_delete(arg(0)).await,
        "files.list" => ctx.files_list(arg(0)).await,
        "regenerate" => {
            ctx.session_regenerate_with(arg(0)).await?;
            let state = ctx.session.as_ref().map(|state| crate::cache::locked(state).told());
            Ok(state.unwrap_or_default())
        }
        "endSessions" => ctx.end_sessions_of(arg(0)).await,
        "revalidatePath" => {
            ctx.revalidate_path(&text(0)).await;
            Ok(Value::Undefined)
        }
        "revalidateTag" => {
            ctx.revalidate_tag(&text(0)).await;
            Ok(Value::Undefined)
        }
        _ => Err(unknown(&what)),
    }
}

async fn kv(kv: crate::data::KvCalls<'_>, call: &str, key: &Value, value: &Value, options: &Value) -> Result<Value> {
    match call {
        "get" => kv.get(key).await,
        "set" => kv.set(key, value, options).await,
        "delete" => kv.delete(key).await,
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss, clippy::cast_precision_loss)]
        "increment" => {
            let count = kv.0.increment(&key.to_js_string(), value.get("ttl").to_number() as u64).await?;
            Ok(Value::Number(count as f64))
        }
        _ => Err(unknown(call)),
    }
}

/// Something the handler does to its request, in the order it does it.
///
/// # Errors
/// As the function of [`Ctx`] says. The JavaScript has looked at the same things before.
pub(super) fn perform(ctx: &Arc<Ctx>, call: &[Value]) -> Result<()> {
    let arg = |i: usize| call.get(i).unwrap_or(&Value::Undefined);
    let text = |i: usize| arg(i).to_js_string();
    match text(0).as_str() {
        "cookies" => ctx.read_cookies(),
        "session" => drop(ctx.session_is_new()?),
        "header" => ctx.try_set_header(&text(1), &text(2))?,
        "set" => drop(ctx.session_set(&text(1), arg(2))?),
        "delete" => drop(ctx.session_delete(&text(1))?),
        // A value that was changed in place.
        "put" => {
            let value = arg(2).json_tree()?;
            ctx.with_session(|s| s.put(&text(1), value))?;
        }
        "destroy" => {
            ctx.session_destroy_with(arg(1))?;
            ctx.with_session(|s| s.named(text(2)))?;
        }
        "local" => ctx.set_local(&text(1), arg(2).clone()),
        "forget" => {
            if let Ok(mut locals) = ctx.locals.lock() {
                locals.shift_remove(&text(1));
            }
        }
        "audit" => ctx.audit(&text(1), arg(2).clone()),
        "emit" => match arg(2) {
            Value::Undefined => ctx.channel(&text(1))?.broadcast(arg(3), arg(4)),
            room => ctx.channel(&text(1))?.to(room)?.emit(arg(3), arg(4)),
        },
        "close" => {
            let why = match arg(3) {
                Value::Undefined => crate::other(text(4)),
                status => crate::js::error(status, text(4)),
            };
            ctx.channel(&text(1))?.to(arg(2))?.close(&why);
        }
        what => return Err(unknown(what)),
    }
    Ok(())
}

fn unknown(what: &str) -> Error {
    Fault::new("TypeError", format!("The program knows no `{what}`")).into()
}
