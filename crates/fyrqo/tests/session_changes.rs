//! Requests of one visitor that change the stored session at the same time: each applies its own changes to the newest
//! data, a sign-in and a sign-out always happen, and a session that ended does not come back. The TypeScript side is
//! `packages/fyrqo/test/server/session-changes.test.ts`.

use futures_executor::block_on;
use fyrqo::BoxFuture;
use fyrqo::session::{KvSessionStore, SessionConfig, SessionData, SessionStore, State, load, open, save};
use serde_json::{Value, json};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

const KEY: &str = "k-0123456789abcdef-0123456789abcdef";
const NOW: i64 = 1_800_000_000;

fn config() -> SessionConfig {
    let secrets = vec![KEY.to_string()];
    SessionConfig { cookie: "sid".into(), max_age: 86_400, idle: 1800, secrets, stored: true, dev: false }
}

/// A visitor with a stored session; `sid` is its cookie.
struct Visitor<S> {
    store: S,
    sid: String,
}

/// The value of a `Set-Cookie` line.
fn sid_of(line: Option<String>) -> String {
    let line = line.unwrap_or_default();
    let value = line.split(';').next().and_then(|pair| pair.strip_prefix("sid=")).unwrap_or_default();
    fyrqo::router::decode_uri_component(value).unwrap()
}

impl<S: SessionStore> Visitor<S> {
    fn new(store: S, values: Value) -> Self {
        let first = Mutex::new(State::fresh(NOW, false));
        for (key, value) in values.as_object().unwrap() {
            first.lock().unwrap().set(key, value.clone());
        }
        let sid = sid_of(block_on(save(&first, &config(), Some(&store), NOW)).unwrap());
        Visitor { store, sid }
    }
    /// The session as a request with this cookie finds it.
    fn load(&self, sid: &str) -> Mutex<State> {
        Mutex::new(block_on(load(Some(sid), &config(), Some(&self.store), NOW)).unwrap())
    }
    /// What a request changes in the session it finds now.
    fn asks(&self, change: impl FnOnce(&mut State)) -> Mutex<State> {
        let session = self.load(&self.sid);
        change(&mut session.lock().unwrap());
        session
    }
    /// Ends a request: the cookie it sends, if any.
    fn commit(&self, session: &Mutex<State>) -> Option<String> {
        block_on(save(session, &config(), Some(&self.store), NOW)).unwrap()
    }
    /// The stored data of the session with this cookie, or `null`.
    fn stored(&self, sid: &str) -> Value {
        let session = self.load(sid).into_inner().unwrap();
        if session.is_new { Value::Null } else { Value::Object(session.data) }
    }
}

#[test]
fn each_request_keeps_its_own_changes_values_set_and_deleted() {
    let visitor = Visitor::new(KvSessionStore::memory(), json!({ "cart": ["pen"], "theme": "dark", "flash": "hi" }));
    let all = [
        visitor.asks(|s| s.set("a", json!(1))),
        visitor.asks(|s| s.delete("flash")),
        visitor.asks(|s| s.set("cart", json!(["pen", "ink"]))),
        visitor.asks(|s| s.set("theme", json!("light"))),
        // Code of the app's own can write the data itself.
        visitor.asks(|s| {
            s.data.insert("theme".into(), json!("light"));
            s.set("c", json!(3));
        }),
    ];
    for session in &all {
        assert!(visitor.commit(session).is_some());
    }
    assert_eq!(visitor.stored(&visitor.sid), json!({ "cart": ["pen", "ink"], "theme": "light", "a": 1, "c": 3 }));
}

#[test]
fn a_key_that_one_of_them_deletes_stays_deleted_though_another_has_set_it_meanwhile() {
    let visitor = Visitor::new(KvSessionStore::memory(), json!({ "user": "Ada" }));
    let adds = visitor.asks(|s| s.set("cart", json!(["pen"])));
    let empties = visitor.asks(|s| {
        s.delete("cart");
        s.set("paid", json!(true));
    });
    visitor.commit(&adds);
    visitor.commit(&empties);
    assert_eq!(visitor.stored(&visitor.sid), json!({ "user": "Ada", "paid": true }));
}

#[test]
fn a_sign_in_gets_its_cookie_and_a_new_id_with_the_values_of_both_and_the_old_id_ends() {
    let visitor = Visitor::new(KvSessionStore::memory(), json!({ "cart": ["pen"] }));
    let signs_in = visitor.asks(|s| {
        s.regenerate(NOW);
        s.set("user", json!("Ada"));
    });
    visitor.commit(&visitor.asks(|s| s.set("coupon", json!("X"))));
    let sid = sid_of(visitor.commit(&signs_in));
    assert_ne!(sid, "");
    assert_eq!(visitor.stored(&sid), json!({ "cart": ["pen"], "coupon": "X", "user": "Ada" }));
    assert_eq!(visitor.stored(&visitor.sid), Value::Null);
}

#[test]
fn a_sign_out_ends_the_session_whatever_another_has_written_and_a_slower_change_does_not_bring_it_back() {
    let visitor = Visitor::new(KvSessionStore::memory(), json!({ "user": "Ada" }));
    let out = visitor.asks(|s| s.destroy(NOW));
    let slow = visitor.asks(|s| s.set("b", json!(2)));
    let signs_in = visitor.asks(|s| s.regenerate(NOW));
    visitor.commit(&visitor.asks(|s| s.set("a", json!(1))));
    assert!(visitor.commit(&out).unwrap().contains("Max-Age=0"));
    assert_eq!([visitor.commit(&slow), visitor.commit(&signs_in)], [None, None]);
    assert_eq!(visitor.stored(&visitor.sid), Value::Null);
}

#[test]
fn of_two_sign_ins_at_the_same_moment_each_has_a_session_and_the_later_one_nothing_of_the_old() {
    let visitor = Visitor::new(KvSessionStore::memory(), json!({ "cart": ["pen"], "role": "guest" }));
    // A double click: the browser drops the answer to the first and takes the second one's.
    let [first, second] = [0; 2].map(|_| {
        visitor.asks(|s| {
            s.regenerate(NOW);
            s.set("user", json!("Ada"));
        })
    });
    let [one, two] = [first, second].map(|signs_in| sid_of(visitor.commit(&signs_in)));
    assert_eq!(visitor.stored(&one), json!({ "cart": ["pen"], "role": "guest", "user": "Ada" }));
    assert_eq!(visitor.stored(&two), json!({ "user": "Ada" }));
    assert_ne!(one, two);
    assert_eq!(visitor.stored(&visitor.sid), Value::Null);
}

#[test]
fn a_visitor_who_signed_out_stays_signed_out_though_a_slower_request_renews_the_session() {
    let visitor = Visitor::new(KvSessionStore::memory(), json!({ "cart": ["pen"] }));
    let signs_in = visitor.asks(|s| {
        s.regenerate(NOW);
        s.set("user", json!("Ada"));
    });
    let sid = sid_of(visitor.commit(&signs_in));
    let visitor = Visitor { sid, ..visitor };
    let slow = visitor.asks(|s| {
        s.regenerate(NOW);
        s.set("role", json!("admin"));
    });
    visitor.commit(&visitor.asks(|s| s.destroy(NOW)));
    assert_eq!(visitor.commit(&slow), None);
    assert_eq!(visitor.stored(&visitor.sid), Value::Null);
}

#[test]
fn a_session_begun_after_a_sign_out_has_nothing_of_the_old_one() {
    let visitor = Visitor::new(KvSessionStore::memory(), json!({ "user": "Ada" }));
    let again = visitor.asks(|s| {
        s.destroy(NOW);
        s.set("theme", json!("dark"));
    });
    let sid = sid_of(visitor.commit(&again));
    assert_eq!([visitor.stored(&sid), visitor.stored(&visitor.sid)], [json!({ "theme": "dark" }), Value::Null]);
}

/// A store that refuses to delete, once, as Workers KV does within a second of the last write.
struct Refusing {
    inner: KvSessionStore,
    refuses: AtomicBool,
}

impl SessionStore for Refusing {
    fn get<'a>(&'a self, id: &'a str) -> BoxFuture<'a, fyrqo::Result<Option<SessionData>>> {
        self.inner.get(id)
    }
    fn set<'a>(&'a self, id: &'a str, data: &'a SessionData, ttl: u64) -> BoxFuture<'a, fyrqo::Result<()>> {
        self.inner.set(id, data, ttl)
    }
    fn delete<'a>(&'a self, id: &'a str) -> BoxFuture<'a, fyrqo::Result<()>> {
        if self.refuses.swap(false, Ordering::SeqCst) {
            return Box::pin(async { Err(fyrqo::other("KV DELETE failed: 429 Too Many Requests")) });
        }
        self.inner.delete(id)
    }
}

/// A host whose timers ring at once.
struct Hurried;

impl fyrqo::Platform for Hurried {
    fn env(&self, _name: &str) -> Option<String> {
        None
    }
    fn wait_until(&self, _task: BoxFuture<'static, ()>) {}
    /// The time where the memory store works for no request.
    fn now_ms(&self) -> f64 {
        0.0
    }
    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        Box::pin(async {})
    }
}

#[test]
fn an_old_id_whose_end_the_store_refuses_at_first_is_ended_by_the_next_try() {
    let store = Refusing { inner: KvSessionStore::memory(), refuses: AtomicBool::new(true) };
    let visitor = Visitor::new(store, json!({ "a": 1 }));
    let signs_in = visitor.asks(|s| s.regenerate(NOW));
    let config = config();
    let saved = std::pin::pin!(save(&signs_in, &config, Some(&visitor.store), NOW));
    let sid = sid_of(block_on(fyrqo::platform::scope(std::sync::Arc::new(Hurried), saved)).unwrap());
    assert_eq!([visitor.stored(&sid), visitor.stored(&visitor.sid)], [json!({ "a": 1 }), Value::Null]);
    let payload: Value = serde_json::from_str(&open(&sid, &[KEY.to_string()], "sid").unwrap()).unwrap();
    assert_eq!(payload["i"], signs_in.lock().unwrap().id.as_str());
}
