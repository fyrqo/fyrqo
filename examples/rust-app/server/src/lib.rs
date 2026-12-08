//! Rust the TS app calls: `import { greet } from 'rust:rust_app_server'`.
//! In `fyrqo dev` it runs as a native addon; `fyrqo build` links it into the server binary.

/// A greeting (any Rust crate can be used here).
#[fyrqo::export]
pub fn greet(name: &str) -> String {
    let name = name.trim();
    format!("Hello, {}!", if name.is_empty() { "world" } else { name })
}

#[derive(serde::Serialize)]
pub struct Stats {
    pub words: usize,
    pub chars: usize,
}

/// Async functions and `Result` work too: an `Err` becomes a thrown error in TS.
#[fyrqo::export]
pub async fn stats(text: String) -> Result<Stats, String> {
    if text.len() > 10_000 {
        return Err("text too long".into());
    }
    Ok(Stats { words: text.split_whitespace().count(), chars: text.chars().count() })
}
