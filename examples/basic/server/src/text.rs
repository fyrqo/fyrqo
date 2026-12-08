use serde::Serialize;

/// A URL slug: lowercase ASCII words joined by `-`.
#[fyrqo::export]
pub fn slugify(title: &str) -> String {
    let mut out = String::new();
    for word in title.split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| !w.is_empty()) {
        if !out.is_empty() {
            out.push('-');
        }
        out.push_str(&word.to_ascii_lowercase());
    }
    out
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextStats {
    pub words: u32,
    pub chars: u32,
    pub reading_minutes: f64,
}

/// Word and character counts, and minutes to read at 200 words a minute.
#[fyrqo::export]
pub async fn stats(text: String) -> Result<TextStats, String> {
    if text.len() > 100_000 {
        return Err("text is too long".into());
    }
    let words = text.split_whitespace().count() as u32;
    Ok(TextStats { words, chars: text.chars().count() as u32, reading_minutes: (f64::from(words) / 200.0).ceil() })
}
