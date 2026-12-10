// Shared by crates/fyrqo/tests/data.rs (the derive) and packages/fyrqo/test/cli/crates.test.ts (the
// fast scanner): both must produce the TS in data.json.
use std::collections::HashMap;

#[derive(serde::Serialize, fyrqo::Data)]
#[serde(rename_all = "camelCase")]
pub struct Post {
    pub slug: String,
    pub title: String,
    pub published_at: Option<String>,
    pub tags: Vec<Tag>,
    #[serde(skip)]
    pub secret: String,
    #[serde(rename = "n")]
    pub word_count: u32,
    #[serde(default)]
    pub views: u64,
}

#[derive(serde::Serialize, fyrqo::Data)]
pub struct Tag {
    pub name: String,
    pub weight: f64,
    pub meta: HashMap<String, Option<i32>>,
    pub pair: (String, bool),
    pub any: serde_json::Value,
}

/// Internally tagged.
#[derive(serde::Serialize, fyrqo::Data)]
#[serde(tag = "kind")]
pub enum Block {
    Text { body: String },
    Image { src: String, alt: Option<String> },
    Rule,
    Embed(Tag),
}

/// Externally tagged (serde's default), variants renamed.
#[derive(serde::Serialize, fyrqo::Data)]
#[serde(rename_all = "snake_case")]
pub enum Event {
    Started,
    Moved(i32, i32),
    Named(String),
    #[serde(rename_all = "camelCase")]
    Done { took_ms: u64, ok: bool },
}

/// Adjacently tagged.
#[derive(serde::Serialize, fyrqo::Data)]
#[serde(tag = "t", content = "c")]
pub enum Msg {
    Ping,
    Text(String),
    Move { x: i32 },
}

/// Untagged.
#[derive(serde::Serialize, fyrqo::Data)]
#[serde(untagged)]
pub enum Id {
    Num(u64),
    Text(String),
    Nothing,
}

#[derive(serde::Serialize, fyrqo::Data)]
pub struct Slug(pub String);

#[derive(serde::Serialize, fyrqo::Data)]
pub struct Point(pub f32, pub f32);

#[derive(serde::Serialize, fyrqo::Data)]
pub struct Page {
    pub items: Vec<Option<Block>>,
    #[serde(flatten)]
    pub meta: Tag,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next: Option<Slug>,
    #[serde(rename = "my-key")]
    pub dashed: [u8; 4],
}
