//! What an app of the reader has around an excerpt.
pub use fyrqo::{App, Method, json};
pub use std::sync::Arc;
use fyrqo::{BoxFuture, Result, Value};

#[derive(serde::Serialize, fyrqo::Data)]
pub struct Post {
    pub slug: String,
    pub title: String,
}

pub async fn load_post(slug: &str) -> Result<Post> {
    Ok(Post { slug: slug.into(), title: "Hello".into() })
}

#[derive(serde::Serialize)]
pub struct User {
    pub id: String,
}

pub fn find(id: &str) -> User {
    User { id: id.into() }
}

/// Where the databases of the excerpts are.
#[allow(non_upper_case_globals)]
pub static url: &str = "postgres://localhost/app";
#[allow(non_upper_case_globals)]
pub static redis: &str = "redis://localhost";

/// A package with a driver for Postgres.
pub mod acme_postgres {
    use super::{BoxFuture, Result, Value};

    pub struct Postgres(pub String);

    impl Postgres {
        pub fn connect(address: &str) -> std::io::Result<Self> {
            Ok(Self(address.into()))
        }
    }

    impl fyrqo::data::Database for Postgres {
        fn query<'a>(&'a self, _sql: &'a str, _params: &'a [Value]) -> BoxFuture<'a, Result<Vec<Value>>> {
            Box::pin(async { Ok(Vec::new()) })
        }
        fn run<'a>(&'a self, _sql: &'a str, _params: &'a [Value]) -> BoxFuture<'a, Result<Value>> {
            Box::pin(async { Ok(Value::Undefined) })
        }
    }
}

/// A store over a client of the reader's own.
pub struct MyRedis(pub String);

impl MyRedis {
    pub fn new(client: &str) -> Self {
        Self(client.into())
    }
}

impl fyrqo::data::KvStore for MyRedis {
    fn get<'a>(&'a self, _key: &'a str) -> BoxFuture<'a, Result<Value>> {
        Box::pin(async { Ok(Value::Undefined) })
    }
    fn set<'a>(&'a self, _key: &'a str, _value: &'a Value, _ttl: Option<f64>) -> BoxFuture<'a, Result<()>> {
        Box::pin(async { Ok(()) })
    }
    fn delete<'a>(&'a self, _key: &'a str) -> BoxFuture<'a, Result<()>> {
        Box::pin(async { Ok(()) })
    }
}
