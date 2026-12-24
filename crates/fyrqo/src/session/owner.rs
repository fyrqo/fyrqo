//! Whose a session is (RFC 0045 §2), as `server/session-owner.ts`: the cookie carries the owner that
//! `ctx.session.regenerate({ owner })` named, and the owner's mark of that moment. `ctx.kv` holds the mark under
//! `fyrqo:session-owner:<owner>`. To end all sessions of a person is to write a new mark: a session with another one is
//! as if there were none. No mark there means that nothing was ended for as long as a session can live.

use super::{State, new_id};
use crate::cache::locked;
use crate::data::KvStore;
use crate::defaults as d;
use crate::js::Value;
use crate::{Ctx, Error, Result};
use std::sync::Mutex;

const FORGETS: &str = "[fyrqo] ctx.session: which sessions were ended is kept in ctx.kv, and that is in memory here: a \
                       restart would bring ended sessions back, and other workers would not know. Set a stored driver \
                       (`data.kv` in fyrqo.config.ts), or keep the sessions in ctx.kv too (`sessions({ store: 'kv' })`).";
const NO_OWNER: &str = "[fyrqo] ctx.session: this session has no owner, so nobody knows the others. Name the owner at \
                        the sign-in: `await ctx.session.regenerate({ owner: user.id })`.";

/// How an app's sessions live, for the marks of their owners. The default: an app without sessions.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Life {
    /// `session.maxAge`.
    pub max_age: Option<u64>,
    /// The sessions outlive what is in memory: they are in the cookie, or in a store of the app's own.
    pub outlive: bool,
    pub dev: bool,
}

/// The owners' marks in the `ctx.kv` of an app.
#[derive(Clone, Copy)]
pub(crate) struct Owners<'a> {
    kv: &'a dyn KvStore,
    life: Life,
}

/// A failure of `ctx.kv`, said as one: the request fails, an ended session is never taken for a live one.
fn failed(op: &str, e: &Error) -> Error {
    let message = format!("[fyrqo] the sessions of an owner: ctx.kv.{op} failed");
    Error::Thrown { name: "Error", message, cause: Some(e.to_string()) }
}

fn type_error(message: String) -> Error {
    Error::Thrown { name: "TypeError", message, cause: None }
}

/// An owner as the app gives one. An id that is missing by mistake must not make a session that nobody can end.
fn checked(owner: &Value) -> Result<String> {
    if let Value::String(text) = owner
        && !text.is_empty()
        && text.encode_utf16().count() as u64 <= d::SESSION_OWNER_LENGTH
    {
        return Ok(text.to_string());
    }
    let length = d::SESSION_OWNER_LENGTH;
    Err(type_error(format!(
        "[fyrqo] ctx.session: `owner` is a text of 1 to {length} characters, such as the user's id"
    )))
}

impl Owners<'_> {
    /// Whether `ctx.kv` would forget which sessions ended, while these live on.
    fn forgets(&self) -> bool {
        self.life.outlive && self.kv.in_memory()
    }

    /// Refuses where the marks would be forgotten. In development, where a restart ends nothing for good, it says so.
    fn check(&self) -> Result<()> {
        if !self.forgets() {
            return Ok(());
        }
        if !self.life.dev {
            return Err(Error::Other(FORGETS.into()));
        }
        static TOLD: std::sync::Once = std::sync::Once::new();
        TOLD.call_once(|| eprintln!("{FORGETS} Outside development this is an error."));
        Ok(())
    }

    async fn read(&self, owner: &str) -> Result<Value> {
        self.kv.get(&format!("{}{owner}", d::SESSION_OWNER_PREFIX)).await.map_err(|e| failed("get", &e))
    }

    /// The mark that a session gets which becomes the owner's now.
    async fn mark(&self, owner: &str) -> Result<Option<String>> {
        self.check()?;
        Ok(match self.read(owner).await? {
            Value::String(mark) => Some(mark.to_string()),
            _ => None,
        })
    }

    /// Whether a session with this mark is still one: nothing was ended since it became the owner's.
    pub(super) async fn holds(&self, owner: &str, mark: Option<&str>) -> Result<bool> {
        if !self.life.dev && self.forgets() {
            return Ok(false);
        }
        Ok(match self.read(owner).await? {
            Value::Undefined | Value::Null => true,
            Value::String(now) => mark == Some(&*now),
            _ => false,
        })
    }

    /// Ends all sessions of `owner`. Gives the new mark, for the one that stays.
    pub(super) async fn end(&self, owner: &str) -> Result<String> {
        self.check()?;
        let mark = new_id();
        let (key, value) = (format!("{}{owner}", d::SESSION_OWNER_PREFIX), Value::str(mark.as_str()));
        // As long as a session can live that is there now, by the clock of any server.
        #[allow(clippy::cast_precision_loss)]
        let ttl = (self.life.max_age.unwrap_or(d::SESSION_MAX_AGE).max(1) + d::SESSION_CLOCK_SKEW) as f64;
        let write = || self.kv.set(&key, &value, Some(ttl));
        crate::data::paced(crate::data::too_soon, write).await.map_err(|e| failed("set", &e))?;
        Ok(mark)
    }
}

/// Whether the session's owner had nothing ended since: yes for one without an owner.
pub(super) async fn live(state: &State, owners: Option<Owners<'_>>) -> Result<bool> {
    match (&state.owner, owners) {
        (None, _) => Ok(true),
        (Some(owner), Some(owners)) => owners.holds(owner, state.mark.as_deref()).await,
        (Some(_), None) => Ok(false),
    }
}

/// Whether another request has ended the session since this one read it.
pub(super) async fn overtaken(state: &Mutex<State>, owners: Option<Owners<'_>>) -> Result<bool> {
    let whose = {
        let state = locked(state);
        state.owner.clone().map(|owner| (owner, state.mark.clone()))
    };
    match (whose, owners) {
        (None, _) => Ok(false),
        (Some((owner, mark)), Some(owners)) => Ok(!owners.holds(&owner, mark.as_deref()).await?),
        (Some(_), None) => Ok(true),
    }
}

/// Ends the sessions of `destroy({ everywhere: true })`.
pub(super) async fn settle(state: &Mutex<State>, owners: Option<Owners<'_>>) -> Result<()> {
    let ending = locked(state).ending.clone();
    if let (Some(owner), Some(owners)) = (ending, owners) {
        owners.end(&owner).await?;
        locked(state).ending = None;
    }
    Ok(())
}

/// What the options of `regenerate(options)` ask for: the owner they name, and whether the others end.
fn asked(options: &Value) -> Result<(Option<String>, bool)> {
    let given = match options {
        Value::Object(o) => o.get("owner").map(checked).transpose()?,
        _ => None,
    };
    let others = match options.get("others") {
        Value::Undefined => false,
        Value::String(which) if &*which == "end" => true,
        _ => return Err(type_error("[fyrqo] ctx.session.regenerate: `others` is 'end'".into())),
    };
    Ok((given, others))
}

/// The owner and the mark that `regenerate(options)` writes into the cookie. It fails before anything has changed.
async fn renew(state: &Mutex<State>, owners: Owners<'_>, options: &Value) -> Result<()> {
    let (given, others) = asked(options)?;
    if given.is_none() && !others {
        return Ok(());
    }
    let own = locked(state).owner.clone();
    let Some(owner) = given.or(own) else { return Err(Error::Other(NO_OWNER.into())) };
    settle(state, Some(owners)).await?;
    // Else a session that was ended a moment ago would end the others, or stay with its data under the new mark.
    if overtaken(state, Some(owners)).await? {
        return Err(Error::Other("[fyrqo] ctx.session.regenerate: another request ended this session".into()));
    }
    let mark = if others { Some(owners.end(&owner).await?) } else { owners.mark(&owner).await? };
    let mut state = locked(state);
    state.last = Some(owner.clone());
    state.owner = Some(owner);
    state.mark = mark;
    Ok(())
}

impl State {
    /// `destroy({ everywhere: true })`: the owner's sessions end when the answer is written.
    fn end_all(&mut self) -> Result<()> {
        // A visitor who came without a session, or whose was ended already, has nothing to end.
        if self.last.is_none() && !self.is_new {
            return Err(Error::Other(NO_OWNER.into()));
        }
        self.ending = self.last.clone();
        Ok(())
    }
}

impl Ctx {
    /// The owners of the app's sessions; none without a `ctx.kv`.
    pub(crate) fn owners(&self) -> Option<Owners<'_>> {
        self.kv.as_deref().map(|kv| Owners { kv, life: self.named.sessions })
    }

    /// `await ctx.session.regenerate({ owner, others: 'end' })`: whose session it is from now on, and whether the
    /// owner's other sessions end. Nothing changes when it fails.
    pub async fn session_regenerate_with(&self, options: &Value) -> Result<Value> {
        // Sessions that are off or have no keys say so.
        self.session_is_new()?;
        if self.crossing.is_some() {
            // The TypeScript server has the marks, and does it.
            asked(options)?;
            let options = options.json_tree()?;
            return self.session_renewed(|| serde_json::json!(["regenerate", options]));
        }
        if let (true, Some(state)) = (options.truthy(), &self.session) {
            let owners = self.owners().ok_or_else(|| crate::other("[fyrqo] ctx.session: `owner` needs ctx.kv"))?;
            renew(state, owners, options).await?;
        }
        self.session_regenerate()
    }

    /// `ctx.session.destroy({ everywhere: true })`: also ends all other sessions of its owner.
    pub fn session_destroy_with(&self, options: &Value) -> Result<Value> {
        let everywhere = options.get("everywhere").truthy();
        if self.crossing.is_some() {
            return self.session_dropped(|| serde_json::json!(["destroy", { "everywhere": everywhere }]));
        }
        if everywhere {
            self.with_session(State::end_all)??;
        }
        self.session_destroy()
    }

    /// `await endSessions(ctx, owner)`: ends all sessions of `owner`, as `regenerate({ owner })` named them. Their next
    /// request has none. It works in a job and a webhook too, where there is no session.
    pub async fn end_sessions(&self, owner: &str) -> Result<()> {
        self.end_sessions_of(&Value::str(owner)).await.map(|_| ())
    }

    /// [`Ctx::end_sessions`] of compiled TypeScript.
    #[doc(hidden)]
    pub async fn end_sessions_of(&self, owner: &Value) -> Result<Value> {
        let owner = checked(owner)?;
        if self.crossed(|| serde_json::json!(["endSessions", owner])) {
            return Ok(Value::Undefined);
        }
        let owners = self.owners().ok_or_else(|| crate::other("ctx.kv is not configured"))?;
        owners.end(&owner).await.map(|_| Value::Undefined)
    }
}
