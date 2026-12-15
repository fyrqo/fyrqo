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

use crate::js::Value;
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

/// One instance of a store.
pub struct Instance {
    def: &'static Def,
    id: String,
    slots: Mutex<Slots>,
    /// `setup`'s values, for `$reset`.
    defaults: Slots,
    /// A `session` store: its serialized fields when it was loaded, to save it only if it changed.
    pub(crate) loaded: Option<String>,
}

impl Instance {
    fn new(def: &'static Def, id: String) -> crate::Result<Instance> {
        let slots = (def.setup)()?;
        Ok(Instance { def, id, defaults: slots.clone(), slots: Mutex::new(slots), loaded: None })
    }

    fn lock(&self) -> MutexGuard<'_, Slots> {
        // A panic inside an action leaves the values it had written: the next request goes on with them.
        self.slots.lock().unwrap_or_else(PoisonError::into_inner)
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
        f(&mut self.lock())
    }

    /// `$snapshot()`: the plain value of every field, in the order `setup` returns them.
    pub fn snapshot(&self) -> Value {
        let slots = self.lock();
        Value::object(self.def.fields.iter().map(|(name, slot)| (*name, slots.get(*slot))))
    }

    /// `$patch(data)`: sets the fields `data` has (as own properties), at once.
    pub fn patch(&self, data: &Value) {
        let Value::Object(data) = data else { return };
        let mut slots = self.lock();
        for (name, slot) in self.def.fields {
            if let Some(v) = data.get(*name) {
                slots.set(*slot, v.clone());
            }
        }
    }

    /// `$reset(fields?)`: back to `setup`'s values, all fields or those named.
    pub fn reset(&self, fields: &Value) {
        let only: Option<Vec<String>> = match fields {
            Value::Undefined => None,
            Value::Array(names) => Some(names.iter().map(Value::to_js_string).collect()),
            _ => Some(Vec::new()),
        };
        let mut slots = self.lock();
        for (name, slot) in self.def.fields {
            if only.as_ref().is_none_or(|o| o.iter().any(|n| n == name)) {
                slots.set(*slot, self.defaults.get(*slot));
            }
        }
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

/// The instance id: the store's, then `:<key>` for `useStore(def, { key })`.
fn instance_id(def: &Def, key: &Value) -> String {
    if matches!(key, Value::Undefined) { def.id.to_string() } else { format!("{}:{}", def.id, key.to_js_string()) }
}

/// `app` stores: one per process (on Workers, per isolate).
struct AppStores(Mutex<Option<HashMap<String, Arc<Instance>>>>);

// Wasm is single-threaded: the lock is never contended.
#[cfg(target_arch = "wasm32")]
unsafe impl Sync for AppStores {}

static APP: AppStores = AppStores(Mutex::new(None));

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
                let map = app.get_or_insert_with(HashMap::new);
                if let Some(found) = map.get(&id) {
                    return Ok(found.clone());
                }
                let made = Arc::new(Instance::new(def, id.clone())?);
                map.insert(id, made.clone());
                Ok(made)
            }
            Scope::Request | Scope::Session => {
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
        let saved = session.lock().ok().and_then(|s| s.get(&session_key(&store.id)).cloned());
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

/// Development: an `app` store used in rendering without `handoff`, once per store, in the TS runtime's words.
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
    let json = crate::serial::stringify(state)?;
    let mut out = String::with_capacity(json.len() + 64);
    out.push_str(if first {
        "<script type=\"application/json\" id=\"fyrqo-state\">"
    } else {
        "<script type=\"application/json\" data-fyrqo-state>"
    });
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
