//! The in-memory KV store passes the conformance checks of `fyrqo::data::conformance`, and a store that breaks a
//! rule fails the check for it. (The SQLite and folder drivers are checked in `fyrqo-server`.)

use fyrqo::data::conformance::{self, Failure, KvOptions};
use fyrqo::data::{KvStore, MemoryKv};
use fyrqo::platform::{Platform, TestPlatform};
use fyrqo::{BoxFuture, Result, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

/// The system clock, and a `sleep` that blocks the test's thread (the executor here runs one future).
struct Sleeps;

impl Platform for Sleeps {
    fn env(&self, _name: &str) -> Option<String> {
        None
    }
    fn wait_until(&self, task: BoxFuture<'static, ()>) {
        drop(task);
    }
    fn now_ms(&self) -> f64 {
        TestPlatform::default().now_ms()
    }
    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()> {
        Box::pin(async move { std::thread::sleep(std::time::Duration::from_millis(ms)) })
    }
}

fn names(failures: &[Failure]) -> Vec<&'static str> {
    failures.iter().map(|f| f.check).collect()
}

/// Keeps values as they were given, and never expires them.
#[derive(Default)]
struct Forgetful(Mutex<HashMap<String, Value>>);

impl KvStore for Forgetful {
    fn get<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<Value>> {
        let v = self.0.lock().unwrap().get(key).cloned().unwrap_or(Value::Null);
        Box::pin(async move { Ok(v) })
    }
    fn set<'a>(&'a self, key: &'a str, value: &'a Value, _ttl: Option<f64>) -> BoxFuture<'a, Result<()>> {
        self.0.lock().unwrap().insert(key.to_string(), value.clone());
        Box::pin(async { Ok(()) })
    }
    fn delete<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<()>> {
        self.0.lock().unwrap().remove(key);
        Box::pin(async { Ok(()) })
    }
}

#[test]
fn memory_kv_passes_and_a_store_that_breaks_a_rule_fails() {
    fyrqo::platform::set_current(Arc::new(Sleeps));
    let failures = futures_executor::block_on(conformance::kv_store(&MemoryKv::new(), KvOptions::default()));
    assert!(failures.is_empty(), "{failures:#?}");
    let failures = futures_executor::block_on(conformance::kv_store(&Forgetful::default(), KvOptions::default()));
    assert_eq!(names(&failures), ["kv: a value with a ttl expires", "kv: a value that is not JSON rejects"]);
    // A store whose shortest TTL is long skips the wait.
    let failures = futures_executor::block_on(conformance::kv_store(&Forgetful::default(), KvOptions { ttl: None }));
    assert_eq!(names(&failures), ["kv: a value that is not JSON rejects"]);
}
