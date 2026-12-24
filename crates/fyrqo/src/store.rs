//! Stores on the Rust runtime (RFC 0016): what the TS → Rust compiler makes of a `defineStore` module, and the
//! instances `useStore` gets, with the TS runtime's scopes (`packages/fyrqo/src/store/store.ts`):
//!   - `request` (the default): one per request, the same in hooks, loaders, actions, endpoints and rendering;
//!   - `session`: one per request, started from its copy in the session (`fyrqo:<id>`, the serialized form) and
//!     saved there when the response is ready, if it changed;
//!   - `app`: one per server process, shared by every request behind a lock;
//!   - `browser`: a fresh one per use, never registered or handed off.
//!
//! A store's signals are slots of one [`Slots`]; its computeds, getters and actions are compiled functions over
//! them. An action runs with the instance locked, so on an `app` store two requests can't interleave inside one,
//! as one JavaScript thread can't.
//!
//! An `app` store with `sync: true` is kept in step with the other server instances through the app's
//! [`crate::pubsub::PubSub`] (`App::builder().pubsub(…)`), as on the TS runtime (`store/sync.ts`): each change is
//! published with its time and this instance's id, and of two changes to one field the later wins on every instance.

use crate::js::Value;
use crate::pubsub::{Outbox, PubSub, Stamp, StoreMessage, Unsubscribe};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

/// Which instance `useStore` gets (`scope` in the store's options).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Scope {
    Request,
    Session,
    App,
    Browser,
}

/// What goes to the browser with a page that uses the store (`handoff`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Handoff {
    /// Every field (`true`, the default except for `app`).
    All,
    /// Nothing (`false`).
    Never,
    /// These fields.
    Fields(&'static [&'static str]),
    /// An `app` store without `handoff`: nothing, and a development warning.
    Unset,
}

/// A store definition, as the compiler writes it for `defineStore(id, setup, options)`.
pub struct Def {
    pub id: &'static str,
    pub scope: Scope,
    pub handoff: Handoff,
    /// The signals the store returns: their names, in the order `setup` returns them, and the slot of each.
    pub fields: &'static [(&'static str, usize)],
    /// The first value of every signal of the store, by slot.
    pub setup: fn() -> crate::Result<Slots>,
    /// `sync: true`: an `app` store kept in step with the other server instances.
    pub sync: bool,
    /// `persist.version`: an instance takes changes of the same version only.
    pub version: f64,
}

/// The values of a store's signals, by slot.
#[derive(Clone, Debug, Default)]
pub struct Slots(Vec<Value>);

impl Slots {
    pub fn new(values: Vec<Value>) -> Slots {
        Slots(values)
    }
    /// `signal.value`.
    pub fn get(&self, slot: usize) -> Value {
        self.0.get(slot).cloned().unwrap_or_default()
    }
    /// `signal.value = value`.
    pub fn set(&mut self, slot: usize, value: Value) {
        if let Some(v) = self.0.get_mut(slot) {
            *v = value;
        }
    }
}

/// An `app` store's link to the other server instances (`sync: true`).
struct Peers {
    /// This instance's id in its messages.
    me: String,
    outbox: Arc<Outbox>,
    /// The latest time seen: this instance's changes are stamped after it.
    clock: f64,
    /// When each field last changed, here or on another instance.
    at: HashMap<&'static str, Stamp>,
    stop: Option<Unsubscribe>,
}

/// One instance of a store.
pub struct Instance {
    def: &'static Def,
    id: String,
    slots: Mutex<Slots>,
    /// `setup`'s values, for `$reset`.
    defaults: Slots,
    /// A `session` store: its serialized fields when it was loaded, to save it only if it changed.
    pub(crate) loaded: Option<String>,
    /// `sync: true`: the other instances. Locked after `slots`, never before.
    peers: Mutex<Option<Peers>>,
}

/// `Object.is`: what counts as a change of a field.
fn same(a: &Value, b: &Value) -> bool {
    crate::js::strict_eq(a, b) || matches!((a, b), (Value::Number(x), Value::Number(y)) if x.is_nan() && y.is_nan())
}

impl Instance {
    fn new(def: &'static Def, id: String) -> crate::Result<Instance> {
        let slots = (def.setup)()?;
        Ok(Instance {
            def,
            id,
            defaults: slots.clone(),
            slots: Mutex::new(slots),
            loaded: None,
            peers: Mutex::default(),
        })
    }

    fn lock(&self) -> MutexGuard<'_, Slots> {
        // A panic inside an action leaves the values it had written: the next request goes on with them.
        self.slots.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn peers(&self) -> MutexGuard<'_, Option<Peers>> {
        self.peers.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Keeps this instance in step with the store's instances on the other servers, through `ps`, as `me`.
    pub fn link(self: &Arc<Self>, ps: Arc<dyn PubSub>, me: String) {
        let topic = format!("{}{}", crate::defaults::PUBSUB_STORE_TOPIC, self.id);
        let store = Arc::downgrade(self);
        let own = me.clone();
        let stop = ps.subscribe(
            &topic,
            Arc::new(move |text: &str| {
                if let Some(store) = store.upgrade() {
                    store.receive(text, &own);
                }
            }),
        );
        let outbox = Outbox::new(ps, topic, format!("store '{}'", self.id));
        *self.peers() = Some(Peers { me, outbox, clock: 0.0, at: HashMap::new(), stop: Some(stop) });
    }

    /// A message from the other instances: the fields it changed later than this instance last saw them.
    fn receive(&self, text: &str, me: &str) {
        let Some(m) = StoreMessage::decode(text) else { return };
        // Its own message, or one of another version (an instance of the previous release, during a deploy).
        if m.stamp.i == me || m.v != self.def.version {
            return;
        }
        let Value::Object(data) = &m.d else { return };
        let mut slots = self.lock();
        let mut peers = self.peers();
        let Some(p) = peers.as_mut() else { return };
        p.clock = p.clock.max(m.stamp.t);
        for (name, slot) in self.def.fields {
            if let Some(v) = data.get(*name)
                && m.stamp.later(p.at.get(name))
            {
                p.at.insert(*name, m.stamp.clone());
                slots.set(*slot, v.clone());
            }
        }
    }

    /// Runs `f` on the values; on a linked instance, publishes the fields it changed (after the locks are let go).
    fn changing<R>(&self, f: impl FnOnce(&mut Slots) -> R) -> R {
        let mut slots = self.lock();
        if self.peers().is_none() {
            return f(&mut slots);
        }
        let before: Vec<Value> = self.def.fields.iter().map(|(_, s)| slots.get(*s)).collect();
        let out = f(&mut slots);
        let changed: Vec<(&'static str, Value)> = self
            .def
            .fields
            .iter()
            .zip(before)
            .filter(|((_, slot), was)| !same(&slots.get(*slot), was))
            .map(|((name, slot), _)| (*name, slots.get(*slot)))
            .collect();
        if changed.is_empty() {
            return out;
        }
        let sent = {
            let mut peers = self.peers();
            let Some(p) = peers.as_mut() else { return out };
            let now = crate::platform::current().map_or(0.0, |host| host.now_ms()).floor();
            p.clock = now.max(p.clock + 1.0);
            let stamp = Stamp { t: p.clock, i: p.me.clone() };
            for (name, _) in &changed {
                p.at.insert(*name, stamp.clone());
            }
            match (StoreMessage { stamp, v: self.def.version, d: Value::object(changed) }).encode() {
                Ok(text) => Some((p.outbox.clone(), text)),
                Err(e) => {
                    eprintln!("[fyrqo] store '{}': a change can't be sent to the other instances: {e}", self.id);
                    None
                }
            }
        };
        drop(slots);
        // Without the locks: an in-process broker delivers at once, to instances that lock their own.
        if let Some((outbox, text)) = sent {
            outbox.push(text);
        }
        out
    }

    /// `$id`: the store's id, and `:<key>` for a keyed instance.
    pub fn id(&self) -> &str {
        &self.id
    }

    /// The store's definition.
    pub fn def(&self) -> &'static Def {
        self.def
    }

    /// `store.field.value`.
    pub fn get(&self, slot: usize) -> Value {
        self.lock().get(slot)
    }

    /// A computed or a getter of the store: `f` reads the values as they are now.
    pub fn read(&self, f: impl FnOnce(&Slots) -> crate::Result<Value>) -> crate::Result<Value> {
        f(&self.lock())
    }

    /// An action, or a write from outside the store: `f` runs with the instance locked.
    pub fn write(&self, f: impl FnOnce(&mut Slots) -> crate::Result<Value>) -> crate::Result<Value> {
        self.changing(f)
    }

    /// `$snapshot()`: the plain value of every field, in the order `setup` returns them.
    pub fn snapshot(&self) -> Value {
        let slots = self.lock();
        Value::object(self.def.fields.iter().map(|(name, slot)| (*name, slots.get(*slot))))
    }

    /// `$patch(data)`: sets the fields `data` has (as own properties), at once.
    pub fn patch(&self, data: &Value) {
        let Value::Object(data) = data else { return };
        self.changing(|slots| {
            for (name, slot) in self.def.fields {
                if let Some(v) = data.get(*name) {
                    slots.set(*slot, v.clone());
                }
            }
        });
    }

    /// `$reset(fields?)`: back to `setup`'s values, all fields or those named.
    pub fn reset(&self, fields: &Value) {
        let only: Option<Vec<String>> = match fields {
            Value::Undefined => None,
            Value::Array(names) => Some(names.iter().map(Value::to_js_string).collect()),
            _ => Some(Vec::new()),
        };
        self.changing(|slots| {
            for (name, slot) in self.def.fields {
                if only.as_ref().is_none_or(|o| o.iter().any(|n| n == name)) {
                    slots.set(*slot, self.defaults.get(*slot));
                }
            }
        });
    }

    /// What goes to the browser with the page (`handoff`), or `None`.
    pub fn handoff(&self) -> Option<Value> {
        let Value::Object(all) = self.snapshot() else { return None };
        match self.def.handoff {
            Handoff::All => Some(Value::Object(all)),
            Handoff::Never | Handoff::Unset => None,
            Handoff::Fields(names) => Some(Value::object(
                all.iter().filter(|(k, _)| names.contains(&k.as_str())).map(|(k, v)| (k.clone(), v.clone())),
            )),
        }
    }
}

impl Drop for Instance {
    /// An instance that ends stops hearing from the other instances.
    fn drop(&mut self) {
        let stop = self.peers().as_mut().and_then(|p| p.stop.take());
        if let Some(stop) = stop {
            stop();
        }
    }
}

/// The instance id: the store's, then `:<key>` for `useStore(def, { key })`.
fn instance_id(def: &Def, key: &Value) -> String {
    if matches!(key, Value::Undefined) { def.id.to_string() } else { format!("{}:{}", def.id, key.to_js_string()) }
}

/// `app` stores: one per process (on Workers, per isolate), and the broker `sync` stores reach the others through.
#[derive(Default)]
struct App {
    instances: Option<HashMap<String, Arc<Instance>>>,
    /// The app's [`PubSub`], and this instance's id in its messages.
    broker: Option<(Arc<dyn PubSub>, String)>,
}

struct AppStores(Mutex<App>);

// Wasm is single-threaded: the lock is never contended.
#[cfg(target_arch = "wasm32")]
unsafe impl Sync for AppStores {}

static APP: AppStores = AppStores(Mutex::new(App { instances: None, broker: None }));

/// The broker `sync` stores reach the other instances through (`App::builder().pubsub`); `None`: each instance
/// keeps its own. One app per process, as `platform::set_current`.
pub fn set_pubsub(ps: Option<Arc<dyn PubSub>>) {
    let mut app = APP.0.lock().unwrap_or_else(PoisonError::into_inner);
    app.broker = ps.map(|ps| (ps, crate::pubsub::instance_id()));
}

/// The stores of one request: its `request` and `session` instances, in the order they were first used.
#[derive(Default)]
pub struct Stores {
    instances: Mutex<Vec<Arc<Instance>>>,
    /// The request's session, for `session` stores (`None`: the app has no `session`).
    session: Option<Arc<Mutex<crate::session::State>>>,
}

impl Stores {
    /// The stores of a request whose session is `session`.
    pub(crate) fn with_session(session: Option<Arc<Mutex<crate::session::State>>>) -> Stores {
        Stores { instances: Mutex::default(), session }
    }

    /// `useStore(def)`, or `useStore(def, { key })`: the instance its scope gives.
    pub fn use_store(&self, def: &'static Def, key: &Value) -> crate::Result<Arc<Instance>> {
        let id = instance_id(def, key);
        match def.scope {
            Scope::Browser => Ok(Arc::new(Instance::new(def, id)?)),
            Scope::App => {
                let mut app = APP.0.lock().unwrap_or_else(PoisonError::into_inner);
                if let Some(found) = app.instances.as_ref().and_then(|m| m.get(&id)) {
                    return Ok(found.clone());
                }
                let made = Arc::new(Instance::new(def, id.clone())?);
                if def.sync {
                    match &app.broker {
                        Some((ps, me)) => made.link(ps.clone(), me.clone()),
                        None => warn_once(&id, NO_BROKER),
                    }
                }
                app.instances.get_or_insert_with(HashMap::new).insert(id, made.clone());
                Ok(made)
            }
            Scope::Request | Scope::Session => {
                if def.sync {
                    warn_once(def.id, NOT_APP);
                }
                let mut all = self.instances.lock().unwrap_or_else(PoisonError::into_inner);
                if let Some(found) = all.iter().find(|i| i.id == id) {
                    return Ok(found.clone());
                }
                let mut made = Instance::new(def, id)?;
                if def.scope == Scope::Session {
                    self.load(&mut made);
                }
                let made = Arc::new(made);
                all.push(made.clone());
                Ok(made)
            }
        }
    }

    /// A `session` store starts from its copy in the session, when there is one it can read.
    fn load(&self, store: &mut Instance) {
        let Some(session) = &self.session else { return };
        let saved = session.lock().ok().and_then(|mut s| {
            s.used = true;
            s.get(&session_key(&store.id)).cloned()
        });
        if let Some(data) = saved.and_then(|json| crate::serial::parse(&json).ok()) {
            store.patch(&data);
        }
        store.loaded = crate::serial::stringify(&store.snapshot()).ok();
    }

    /// Before the session is written: each `session` store that changed saves itself into it.
    pub(crate) fn save_sessions(&self) {
        let Some(session) = &self.session else { return };
        let all = self.instances.lock().unwrap_or_else(PoisonError::into_inner);
        for store in all.iter().filter(|s| s.def.scope == Scope::Session) {
            let Ok(now) = crate::serial::stringify(&store.snapshot()) else { continue };
            if store.loaded.as_deref() == Some(now.as_str()) {
                continue;
            }
            if let (Ok(json), Ok(mut s)) = (serde_json::from_str(&now), session.lock()) {
                s.set(&session_key(&store.id), json);
            }
        }
    }
}

/// A `sync` store on an app without a broker, in the TS runtime's words.
const NO_BROKER: &str = "`sync: true` needs a pub/sub adapter (`drivers.pubsub` in src/hooks.ts) to reach the other server instances: each instance keeps its own.";
/// A `sync` store that is not `app`.
const NOT_APP: &str = "`sync` keeps `app` stores in step across instances; this store's instances are per request, session or browser, so it does nothing.";

/// A warning about a store, once per store and message.
fn warn_once(id: &str, message: &str) {
    static ONCE: Mutex<Vec<String>> = Mutex::new(Vec::new());
    let key = format!("{id}\n{message}");
    let mut warned = ONCE.lock().unwrap_or_else(PoisonError::into_inner);
    if warned.contains(&key) {
        return;
    }
    warned.push(key);
    eprintln!("[fyrqo] store '{id}': {message}");
}

/// Development: an `app` store used in rendering without `handoff`, once per store, in the TS runtime's words.
#[cfg(feature = "renderer")]
pub(crate) fn warn_unset(id: &str) {
    static WARNED: Mutex<Vec<String>> = Mutex::new(Vec::new());
    let mut warned = WARNED.lock().unwrap_or_else(PoisonError::into_inner);
    if warned.iter().any(|w| w == id) {
        return;
    }
    warned.push(id.to_string());
    eprintln!(
        "[fyrqo] store '{id}' (scope: 'app') is shared by every user, so a page that uses it sends none of it to the browser: islands start from its defaults. Set `handoff` to the fields that may go, or `false` to keep this quiet."
    );
}

/// Where a `session` store keeps its copy in the session.
fn session_key(id: &str) -> String {
    format!("fyrqo:{id}")
}

/// The `<script>` that hands `state` (`{ storeId: fields }`) to the browser, as the TS runtime writes it: `first`
/// is the page's first one (`id="fyrqo-state"`), a later one in a stream is `data-fyrqo-state`.
pub fn state_script(state: &Value, first: bool) -> Result<String, crate::serial::SerialError> {
    state_of(state, if first { "id=\"fyrqo-state\"" } else { "data-fyrqo-state" })
}

/// The same with the script's own attributes.
pub(crate) fn state_of(state: &Value, attributes: &str) -> Result<String, crate::serial::SerialError> {
    let json = crate::serial::stringify(state)?;
    let mut out = String::with_capacity(json.len() + 80);
    out.push_str("<script type=\"application/json\" ");
    out.push_str(attributes);
    out.push('>');
    // `scriptJson`: nothing in the JSON can end the script or the line.
    for c in json.chars() {
        match c {
            '<' => out.push_str("\\u003c"),
            '>' => out.push_str("\\u003e"),
            '\u{2028}' => out.push_str("\\u2028"),
            '\u{2029}' => out.push_str("\\u2029"),
            c => out.push(c),
        }
    }
    out.push_str("</script>");
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> crate::Result<Slots> {
        Ok(Slots::new(vec![Value::Number(1.0), Value::str("a"), Value::Bool(true)]))
    }

    static COUNTER: Def = Def {
        id: "counter",
        scope: Scope::Request,
        handoff: Handoff::All,
        // `secret` (slot 2) is a signal the store keeps to itself.
        fields: &[("count", 0), ("label", 1)],
        setup,
        sync: false,
        version: 1.0,
    };

    static SHARED: Def = Def { id: "shared", scope: Scope::App, handoff: Handoff::Fields(&["label"]), ..COUNTER };

    static FRESH: Def = Def { id: "fresh", scope: Scope::Browser, ..COUNTER };

    /// A value as JSON text, to compare.
    fn json(v: &Value) -> String {
        v.to_json().unwrap_or_default()
    }

    fn set(store: &Instance, slot: usize, value: Value) {
        store
            .write(|s| {
                s.set(slot, value);
                Ok(Value::Undefined)
            })
            .unwrap();
    }

    #[test]
    fn a_request_has_one_instance_per_id_and_key() {
        let stores = Stores::default();
        let a = stores.use_store(&COUNTER, &Value::Undefined).unwrap();
        set(&a, 0, Value::Number(5.0));
        let b = stores.use_store(&COUNTER, &Value::Undefined).unwrap();
        assert_eq!(json(&b.get(0)), json(&Value::Number(5.0)));
        let keyed = stores.use_store(&COUNTER, &Value::str("x")).unwrap();
        assert_eq!(keyed.id(), "counter:x");
        assert_eq!(json(&keyed.get(0)), json(&Value::Number(1.0)));
        // Another request starts from `setup`.
        let other = Stores::default().use_store(&COUNTER, &Value::Undefined).unwrap();
        assert_eq!(json(&other.get(0)), json(&Value::Number(1.0)));
    }

    #[test]
    fn app_stores_are_shared_by_requests_and_browser_stores_by_nothing() {
        let a = Stores::default().use_store(&SHARED, &Value::Undefined).unwrap();
        let b = Stores::default().use_store(&SHARED, &Value::Undefined).unwrap();
        assert!(Arc::ptr_eq(&a, &b));
        let stores = Stores::default();
        let x = stores.use_store(&FRESH, &Value::Undefined).unwrap();
        let y = stores.use_store(&FRESH, &Value::Undefined).unwrap();
        assert!(!Arc::ptr_eq(&x, &y));
    }

    #[test]
    fn snapshot_patch_reset_and_handoff_follow_the_fields() {
        let s = Stores::default().use_store(&COUNTER, &Value::Undefined).unwrap();
        s.patch(&Value::object([
            ("count", Value::Number(3.0)),
            ("secret", Value::Bool(false)),
            ("other", Value::Null),
        ]));
        assert_eq!(json(&s.snapshot()), r#"{"count":3,"label":"a"}"#);
        // Not a field: untouched.
        assert_eq!(json(&s.get(2)), json(&Value::Bool(true)));
        s.patch(&Value::object([("label", Value::str("b"))]));
        s.reset(&Value::array(vec![Value::str("count")]));
        assert_eq!(json(&s.snapshot()), r#"{"count":1,"label":"b"}"#);
        s.reset(&Value::Undefined);
        assert_eq!(json(&s.get(1)), json(&Value::str("a")));
        assert_eq!(s.handoff().map(|h| json(&h)), Some(json(&s.snapshot())));
        let shared = Instance::new(&SHARED, "shared".into()).unwrap();
        assert_eq!(shared.handoff().map(|h| json(&h)).as_deref(), Some(r#"{"label":"a"}"#));
    }

    #[test]
    #[cfg(feature = "renderer")]
    fn the_state_of_a_page_for_every_visitor_says_so() {
        for (stream, tag) in [(true, "id=\"fyrqo-state\">"), (false, "id=\"fyrqo-state\" data-everybody>")] {
            let page = crate::render::Render::new(Arc::default(), false, stream);
            page.use_store(&COUNTER, &Value::Undefined).unwrap();
            let script = page.state_script(true).unwrap();
            assert!(script.starts_with(&format!("<script type=\"application/json\" {tag}")), "{script}");
        }
    }

    #[test]
    fn an_action_runs_with_the_instance_locked() {
        let s = Arc::new(Instance::new(&SHARED, "shared".into()).unwrap());
        let threads: Vec<_> = (0..8)
            .map(|_| {
                let s = s.clone();
                std::thread::spawn(move || {
                    for _ in 0..1000 {
                        s.write(|slots| {
                            let n = crate::js::add(&slots.get(0), &Value::Number(1.0));
                            slots.set(0, n);
                            Ok(Value::Undefined)
                        })
                        .unwrap();
                    }
                })
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        assert_eq!(json(&s.get(0)), json(&Value::Number(8001.0)));
    }

    static SYNCED: Def = Def { id: "synced", scope: Scope::App, sync: true, ..COUNTER };

    /// A broker that holds messages until `release`, so two instances can write before hearing of each other.
    #[derive(Default)]
    struct Held {
        inner: crate::pubsub::MemoryPubSub,
        waiting: Mutex<Vec<(String, String)>>,
    }

    impl Held {
        fn release(&self) {
            let all = std::mem::take(&mut *self.waiting.lock().unwrap());
            for (topic, message) in all {
                futures_util::FutureExt::now_or_never(self.inner.publish(&topic, &message)).unwrap().unwrap();
            }
        }
    }

    impl PubSub for Held {
        fn publish<'a>(&'a self, topic: &'a str, message: &'a str) -> crate::BoxFuture<'a, crate::Result<()>> {
            self.waiting.lock().unwrap().push((topic.to_string(), message.to_string()));
            Box::pin(async { Ok(()) })
        }
        fn subscribe(&self, topic: &str, handler: crate::pubsub::Handler) -> Unsubscribe {
            self.inner.subscribe(topic, handler)
        }
    }

    /// An `app` instance of [`SYNCED`] linked to `ps` as instance `me`.
    fn linked(ps: &Arc<Held>, me: &str) -> Arc<Instance> {
        let store = Arc::new(Instance::new(&SYNCED, "synced".into()).unwrap());
        let ps: Arc<dyn PubSub> = ps.clone();
        store.link(ps, me.into());
        store
    }

    /// What went through the broker, as `(instance, fields)`.
    fn heard(ps: &Arc<Held>) -> (Arc<Mutex<Vec<String>>>, Unsubscribe) {
        let sent = Arc::new(Mutex::new(Vec::new()));
        let into = sent.clone();
        let stop = ps.subscribe(
            "fyrqo:store:synced",
            Arc::new(move |text: &str| {
                let m = StoreMessage::decode(text).unwrap();
                into.lock().unwrap().push(format!("{} {}", m.stamp.i, json(&m.d)));
            }),
        );
        (sent, stop)
    }

    #[test]
    fn a_synced_change_reaches_the_other_instance_and_is_not_sent_back() {
        let ps = Arc::new(Held::default());
        let (sent, _stop) = heard(&ps);
        let a = linked(&ps, "a");
        let b = linked(&ps, "b");
        set(&a, 0, Value::Number(5.0));
        // A write that changes nothing sends nothing.
        set(&a, 1, Value::str("a"));
        a.patch(&Value::object([("label", Value::str("two")), ("count", Value::Number(5.0))]));
        ps.release();
        assert_eq!(json(&b.snapshot()), r#"{"count":5,"label":"two"}"#);
        // Only `a`'s changes, each with the fields it changed; `b` sends nothing back.
        assert_eq!(*sent.lock().unwrap(), [r#"a {"count":5}"#, r#"a {"label":"two"}"#]);
        ps.release();
        assert_eq!(sent.lock().unwrap().len(), 2);
    }

    #[test]
    fn concurrent_writes_end_the_same_on_both_instances() {
        let ps = Arc::new(Held::default());
        let a = linked(&ps, "a");
        let b = linked(&ps, "b");
        // Neither has heard of the other, and no clock (no platform): the same time, so the instance id decides.
        set(&a, 1, Value::str("from a"));
        set(&b, 1, Value::str("from b"));
        ps.release();
        assert_eq!((json(&a.get(1)), json(&b.get(1))), (r#""from b""#.into(), r#""from b""#.into()));
        // `a` writes after hearing of `b`: later than it, so it wins on both.
        set(&a, 1, Value::str("a, after"));
        ps.release();
        assert_eq!((json(&a.get(1)), json(&b.get(1))), (r#""a, after""#.into(), r#""a, after""#.into()));
        // Two fields, one each: both kept, on both.
        set(&a, 0, Value::Number(7.0));
        set(&b, 1, Value::str("b"));
        ps.release();
        assert_eq!(json(&a.snapshot()), r#"{"count":7,"label":"b"}"#);
        assert_eq!(json(&b.snapshot()), json(&a.snapshot()));
    }

    #[test]
    fn messages_of_another_version_or_its_own_are_ignored() {
        let ps = Arc::new(Held::default());
        let b = linked(&ps, "b");
        let send = |i: &str, v: f64, label: &str| {
            let d = Value::object([("label", Value::str(label))]);
            let m = StoreMessage { stamp: Stamp { t: 1.0, i: i.into() }, v, d };
            futures_util::FutureExt::now_or_never(ps.publish("fyrqo:store:synced", &m.encode().unwrap()));
        };
        send("a", 2.0, "v2");
        send("b", 1.0, "echo");
        send("a", 1.0, "ok");
        ps.release();
        assert_eq!(json(&b.get(1)), r#""ok""#);
    }

    #[test]
    fn an_instance_that_ends_unsubscribes() {
        let ps = Arc::new(Held::default());
        let a = linked(&ps, "a");
        let b = linked(&ps, "b");
        assert_eq!(ps.inner.subscribers("fyrqo:store:synced"), 2);
        drop(a);
        assert_eq!(ps.inner.subscribers("fyrqo:store:synced"), 1);
        set(&b, 0, Value::Number(2.0));
        ps.release();
    }

    #[test]
    fn without_a_broker_a_synced_store_stays_per_instance() {
        let store = Stores::default().use_store(&SYNCED, &Value::str("unlinked")).unwrap();
        set(&store, 0, Value::Number(3.0));
        assert_eq!(json(&store.get(0)), "3");
    }

    #[test]
    fn the_state_script_is_the_ts_runtimes() {
        let state = Value::object([("cart", Value::object([("note", Value::str("</script>\u{2028}"))]))]);
        assert_eq!(
            state_script(&state, true).unwrap(),
            "<script type=\"application/json\" id=\"fyrqo-state\">[{\"cart\":1},{\"note\":2},\"\\u003c/script\\u003e\\u2028\"]</script>"
        );
        assert!(
            state_script(&state, false).unwrap().starts_with("<script type=\"application/json\" data-fyrqo-state>")
        );
    }
}
