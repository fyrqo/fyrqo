//! `KvSessionStore`: sessions kept in `ctx.kv` under a prefix (RFC 0018).
//!
//! Its own test binary: `MemoryKv` expires keys by the process-wide platform clock, and `session_store.rs` sets that
//! clock to fixed times for its timeouts. In one process the two raced, and a key written at one time was read at
//! another, already expired (1 run in 8).

use futures_executor::block_on;
use fyrqo::Value;
use fyrqo::session::{KvSessionStore, SessionData, SessionStore};
use std::sync::Arc;

#[test]
fn the_kv_store_keeps_sessions_under_its_prefix() {
    let kv: Arc<dyn fyrqo::data::KvStore> = Arc::new(fyrqo::data::MemoryKv::default());
    let store = KvSessionStore::with_prefix(kv.clone(), "s:");
    let data = SessionData::from_iter([("user".to_string(), serde_json::json!("ada"))]);
    block_on(store.set("abc", &data, 60)).unwrap();
    assert_eq!(block_on(kv.get("s:abc")).unwrap().get("user").to_js_string(), "ada");
    assert_eq!(block_on(store.get("abc")).unwrap(), Some(data));
    block_on(store.delete("abc")).unwrap();
    assert_eq!(block_on(store.get("abc")).unwrap(), None);
    // Not an object under the key: no session.
    block_on(kv.set("s:odd", &Value::str("x"), None)).unwrap();
    assert_eq!(block_on(store.get("odd")).unwrap(), None);
    let memory = KvSessionStore::memory();
    assert_eq!(block_on(memory.get("abc")).unwrap(), None);
}
