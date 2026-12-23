//! `ctx.files` on a folder (`data: { files: { driver: 'fs', path } }`), laid out like
//! `@fyrqo/data`'s `fsFiles`: the files under their keys, content types in `.fyrqo-meta/<key>.json`.

use fyrqo::data::{FILES_META_DIR, FileStore};
use fyrqo::{BoxFuture, Result};
use std::path::{Path, PathBuf};

/// Files in a folder.
pub struct FsFiles {
    root: PathBuf,
}

impl FsFiles {
    pub fn new(root: impl Into<PathBuf>) -> FsFiles {
        FsFiles { root: root.into() }
    }
    fn meta(&self, key: &str) -> PathBuf {
        self.root.join(FILES_META_DIR).join(format!("{key}.json"))
    }
}

fn io(e: std::io::Error) -> fyrqo::Error {
    fyrqo::other(format!("ctx.files: {e}"))
}

/// Whether a read failed because the key names no file: nothing there, a folder, a path below a file, or a name no
/// file can have.
fn is_no_file(kind: std::io::ErrorKind) -> bool {
    use std::io::ErrorKind::{InvalidFilename, IsADirectory, NotADirectory, NotFound};
    matches!(kind, NotFound | IsADirectory | NotADirectory | InvalidFilename)
}

async fn write(path: &Path, data: &[u8]) -> Result<()> {
    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent).await.map_err(io)?;
    }
    tokio::fs::write(path, data).await.map_err(io)
}

async fn remove(path: &Path) -> Result<()> {
    match tokio::fs::remove_file(path).await {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(io(e)),
        _ => Ok(()),
    }
}

impl FileStore for FsFiles {
    fn get_text<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<Option<String>>> {
        Box::pin(async move {
            match tokio::fs::read(self.root.join(key)).await {
                // As `(await ctx.files.get(key)).text()` decodes it: without a leading byte-order mark.
                Ok(bytes) => Ok(Some(fyrqo::body::utf8(&bytes))),
                Err(e) if is_no_file(e.kind()) => Ok(None),
                Err(e) => Err(io(e)),
            }
        })
    }
    fn put<'a>(&'a self, key: &'a str, body: &'a str, content_type: Option<&'a str>) -> BoxFuture<'a, Result<()>> {
        Box::pin(async move {
            write(&self.root.join(key), body.as_bytes()).await?;
            match content_type {
                Some(t) => write(&self.meta(key), serde_json::json!({ "type": t }).to_string().as_bytes()).await,
                None => remove(&self.meta(key)).await,
            }
        })
    }
    fn delete<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<()>> {
        Box::pin(async move {
            remove(&self.root.join(key)).await?;
            remove(&self.meta(key)).await
        })
    }
    fn list<'a>(&'a self, prefix: &'a str) -> BoxFuture<'a, Result<Vec<String>>> {
        Box::pin(async move {
            let mut keys = Vec::new();
            let mut dirs = vec![(self.root.clone(), String::new())];
            while let Some((dir, base)) = dirs.pop() {
                let mut entries = match tokio::fs::read_dir(&dir).await {
                    Ok(e) => e,
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
                    Err(e) => return Err(io(e)),
                };
                while let Some(entry) = entries.next_entry().await.map_err(io)? {
                    let name = entry.file_name().to_string_lossy().into_owned();
                    if base.is_empty() && name == FILES_META_DIR {
                        continue;
                    }
                    let key = if base.is_empty() { name } else { format!("{base}/{name}") };
                    if entry.file_type().await.map_err(io)?.is_dir() {
                        dirs.push((entry.path(), key));
                    } else if key.starts_with(prefix) {
                        keys.push(key);
                    }
                }
            }
            keys.sort();
            Ok(keys)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn files_keep_their_type_and_list_sorted() {
        let dir = std::env::temp_dir().join(format!("fyrqo-files-{}", std::process::id()));
        let files = FsFiles::new(&dir);
        files.put("b/2.txt", "two", Some("text/plain")).await.unwrap();
        files.put("a.txt", "one", None).await.unwrap();
        assert_eq!(files.get_text("b/2.txt").await.unwrap().as_deref(), Some("two"));
        assert!(dir.join(FILES_META_DIR).join("b/2.txt.json").exists());
        assert_eq!(files.list("").await.unwrap(), vec!["a.txt", "b/2.txt"]);
        assert_eq!(files.list("b/").await.unwrap(), vec!["b/2.txt"]);
        files.delete("b/2.txt").await.unwrap();
        assert_eq!(files.get_text("b/2.txt").await.unwrap(), None);
        assert!(!dir.join(FILES_META_DIR).join("b/2.txt.json").exists());
        // Read as `(await ctx.files.get(key)).text()` reads it in TS: without the byte-order mark.
        files.put("export.csv", "\u{feff}amount", None).await.unwrap();
        assert_eq!(files.get_text("export.csv").await.unwrap().as_deref(), Some("amount"));
        let _ = std::fs::remove_dir_all(&dir);
        assert!(fyrqo::data::safe_key("../x").is_err());
        assert!(fyrqo::data::safe_key(".fyrqo-meta/x").is_err());
        assert!(fyrqo::data::safe_key("a//b").is_err());
        assert!(fyrqo::data::safe_key("a/b.png").is_ok());
    }
}
