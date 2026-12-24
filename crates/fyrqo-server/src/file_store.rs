//! `ctx.files` on a folder (`data: { files: { driver: 'fs', path } }`), laid out like the TS runtime's `fsFiles`: the
//! files under their keys, content types in `.fyrqo-meta/<key>.json`. A file there is always whole: it is written to a
//! temporary file (`.fyrqo-meta/tmp/<id>`), which then takes its place by a rename. Readers get the old file or the new
//! one, and a write that fails (a full disk) changes nothing.

use crate::turns::{alone, turn_of};
use futures_util::FutureExt;
use fyrqo::data::{FILES_META_DIR, FileStore};
use fyrqo::{BoxFuture, Result};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};
use std::{fs, io};
use tokio::sync::OwnedMutexGuard;
use uuid::Uuid;

/// The age of a temporary file that no write uses any more.
const OLD: Duration = Duration::from_millis(fyrqo::defaults::DATA_FILES_TEMP_AGE);

/// Files in a folder.
pub struct FsFiles {
    root: PathBuf,
    temps: PathBuf,
    /// When the folder of temporary files was last cleaned.
    cleaned: Mutex<Instant>,
}

impl FsFiles {
    pub fn new(root: impl Into<PathBuf>) -> FsFiles {
        let root = root.into();
        if !root.exists() {
            // Made with the first file. A server started in another folder than before begins with a new one.
            let whole = std::path::absolute(&root).unwrap_or_else(|_| root.clone());
            eprintln!("[fyrqo] new, empty folder for ctx.files: {}", whole.display());
        }
        let temps = root.join(FILES_META_DIR).join("tmp");
        remove_old(&temps);
        FsFiles { root, temps, cleaned: Mutex::new(Instant::now()) }
    }
    fn meta(&self, key: &str) -> PathBuf {
        self.root.join(FILES_META_DIR).join(format!("{key}.json"))
    }
    /// Whether it is time to clean again: what a crash left a moment before the start is old by now.
    fn is_due(&self) -> bool {
        let mut cleaned = self.cleaned.lock().unwrap_or_else(PoisonError::into_inner);
        let due = cleaned.elapsed() > OLD;
        if due {
            *cleaned = Instant::now();
        }
        due
    }
}

fn err(e: impl std::fmt::Display) -> fyrqo::Error {
    fyrqo::other(format!("ctx.files: {e}"))
}

/// Runs `work` on the blocking pool after the writes of `file` that came before: the last one stays, and its type with
/// it.
async fn in_turn(file: &Path, work: impl FnOnce() -> io::Result<()> + Send + 'static) -> Result<()> {
    let run = |turn: OwnedMutexGuard<()>| async {
        let work = move || {
            let _turn = turn;
            work()
        };
        tokio::task::spawn_blocking(work).await.map_err(err)?.map_err(err)
    };
    let turn = turn_of(&file.to_string_lossy());
    match turn.clone().try_lock_owned() {
        Ok(turn) => run(turn).await,
        Err(_) => alone(turn.lock_owned().map(Ok), run).await,
    }
}

/// Runs `make`, which puts a file at `path`; makes its folder when that is missing.
fn into(path: &Path, make: impl Fn() -> io::Result<()>) -> io::Result<()> {
    match (make(), path.parent()) {
        (Err(e), Some(parent)) if e.kind() == io::ErrorKind::NotFound => {
            fs::create_dir_all(parent)?;
            make()
        }
        (done, _) => done,
    }
}

/// A temporary file. It goes when it has not taken its place.
struct Temp(PathBuf);

impl Temp {
    fn new(dir: &Path, data: &[u8]) -> io::Result<Temp> {
        let temp = Temp(dir.join(Uuid::new_v4().to_string()));
        into(&temp.0, || fs::write(&temp.0, data))?;
        Ok(temp)
    }
    /// Moves it to `path`. Whoever reads the old file reads it to its end.
    fn install(self, path: &Path) -> io::Result<()> {
        match into(path, || fs::rename(&self.0, path)) {
            // This folder is on another disk (a mounted volume), where a rename works only from inside it.
            Err(e) if e.kind() == io::ErrorKind::CrossesDevices => {
                let beside = Temp(path.with_file_name(format!("{FILES_META_DIR}-{}", Uuid::new_v4())));
                fs::copy(&self.0, &beside.0)?;
                fs::rename(&beside.0, path)
            }
            done => done,
        }
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// Whether there is no file: nothing has the name, a folder has it, a file has the name of one of its folders, or no
/// file can have it.
fn is_missing(kind: io::ErrorKind) -> bool {
    use io::ErrorKind::{InvalidFilename, IsADirectory, NotADirectory, NotFound};
    matches!(kind, NotFound | IsADirectory | NotADirectory | InvalidFilename)
}

fn is_temp(name: &str) -> bool {
    Uuid::parse_str(name).is_ok()
}

/// Removes what a crash left in the folder of temporary files. A young one can be a write of another process.
fn remove_old(temps: &Path) {
    let Ok(entries) = fs::read_dir(temps) else { return };
    for entry in entries.flatten().filter(|e| is_temp(&e.file_name().to_string_lossy())) {
        let written = entry.metadata().and_then(|m| m.modified()).ok();
        if written.and_then(|t| t.elapsed().ok()).is_some_and(|age| age > OLD) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

fn remove(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// Writes `body` to `file` and its type to `types`. When it fails, both are as before.
fn write(temps: &Path, file: &Path, body: &str, types: &Path, content_type: Option<&str>) -> io::Result<()> {
    let temp = Temp::new(temps, body.as_bytes())?;
    let before = fs::read_to_string(types).ok();
    if before.as_deref() == content_type {
        return temp.install(file);
    }
    let set_type = |to: Option<&str>| match to {
        Some(t) => Temp::new(temps, t.as_bytes())?.install(types),
        None => remove(types),
    };
    // The type first: a new file is never there without it.
    set_type(content_type)?;
    temp.install(file).inspect_err(|_| {
        let _ = set_type(before.as_deref());
    })
}

impl FileStore for FsFiles {
    fn get_text<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<Option<String>>> {
        Box::pin(async move {
            match tokio::fs::read(self.root.join(key)).await {
                // As `(await ctx.files.get(key)).text()` decodes it: without a leading byte-order mark.
                Ok(bytes) => Ok(Some(fyrqo::body::utf8(&bytes))),
                Err(e) if is_missing(e.kind()) => Ok(None),
                Err(e) => Err(err(e)),
            }
        })
    }
    fn put<'a>(&'a self, key: &'a str, body: &'a str, content_type: Option<&'a str>) -> BoxFuture<'a, Result<()>> {
        Box::pin(async move {
            let (file, types, temps) = (self.root.join(key), self.meta(key), self.temps.clone());
            let body = body.to_string();
            let content_type = content_type.map(|t| serde_json::json!({ "type": t }).to_string());
            let clean = self.is_due();
            in_turn(&file.clone(), move || {
                if clean {
                    remove_old(&temps);
                }
                write(&temps, &file, &body, &types, content_type.as_deref())
            })
            .await
        })
    }
    fn delete<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<()>> {
        Box::pin(async move {
            let (file, types) = (self.root.join(key), self.meta(key));
            in_turn(&file.clone(), move || remove(&file).and_then(|()| remove(&types))).await
        })
    }
    fn list<'a>(&'a self, prefix: &'a str) -> BoxFuture<'a, Result<Vec<String>>> {
        Box::pin(async move {
            let mut keys = Vec::new();
            let mut dirs = vec![(self.root.clone(), String::new())];
            while let Some((dir, base)) = dirs.pop() {
                let mut entries = match tokio::fs::read_dir(&dir).await {
                    Ok(e) => e,
                    Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
                    Err(e) => return Err(err(e)),
                };
                while let Some(entry) = entries.next_entry().await.map_err(err)? {
                    let name = entry.file_name().to_string_lossy().into_owned();
                    // The store's own: the types, and a file on its way to its place on another disk.
                    let own = name.strip_prefix(FILES_META_DIR);
                    if own.is_some_and(|rest| {
                        rest.is_empty() && base.is_empty() || rest.strip_prefix('-').is_some_and(is_temp)
                    }) {
                        continue;
                    }
                    let key = if base.is_empty() { name } else { format!("{base}/{name}") };
                    let mut kind = entry.file_type().await.map_err(err)?;
                    if kind.is_symlink() {
                        // A folder of the store can be on another disk.
                        let Ok(target) = tokio::fs::metadata(entry.path()).await else { continue };
                        kind = target.file_type();
                    }
                    if kind.is_dir() {
                        dirs.push((entry.path(), key));
                    } else if kind.is_file() && key.starts_with(prefix) {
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

    /// A folder of the test's own.
    struct Folder(PathBuf);
    impl Folder {
        fn new() -> Folder {
            let dir = std::env::temp_dir().join(format!("fyrqo-files-{}", Uuid::new_v4()));
            fs::create_dir_all(&dir).unwrap();
            Folder(dir)
        }
        /// Every file in it, the store's own too.
        fn on_disk(&self) -> Vec<String> {
            let mut found = Vec::new();
            let mut dirs = vec![self.0.clone()];
            while let Some(dir) = dirs.pop() {
                for entry in fs::read_dir(dir).unwrap() {
                    let path = entry.unwrap().path();
                    if path.is_dir() {
                        dirs.push(path);
                    } else {
                        found.push(path.strip_prefix(&self.0).unwrap().to_string_lossy().into_owned());
                    }
                }
            }
            found.sort();
            found
        }
        fn type_of(&self, key: &str) -> Option<String> {
            fs::read_to_string(self.0.join(FILES_META_DIR).join(format!("{key}.json"))).ok()
        }
    }
    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[tokio::test]
    async fn files_keep_their_type_and_list_sorted() {
        let dir = Folder::new();
        let files = FsFiles::new(&dir.0);
        files.put("b/2.txt", "two", Some("text/plain")).await.unwrap();
        files.put("a.txt", "one", None).await.unwrap();
        assert_eq!(files.get_text("b/2.txt").await.unwrap().as_deref(), Some("two"));
        assert_eq!(dir.type_of("b/2.txt").as_deref(), Some(r#"{"type":"text/plain"}"#));
        assert_eq!(files.list("").await.unwrap(), vec!["a.txt", "b/2.txt"]);
        assert_eq!(files.list("b/").await.unwrap(), vec!["b/2.txt"]);
        files.delete("b/2.txt").await.unwrap();
        assert_eq!(files.get_text("b/2.txt").await.unwrap(), None);
        assert_eq!(dir.on_disk(), vec!["a.txt"]);
        // Read as `(await ctx.files.get(key)).text()` reads it in TS: without the byte-order mark.
        files.put("export.csv", "\u{feff}amount", None).await.unwrap();
        assert_eq!(files.get_text("export.csv").await.unwrap().as_deref(), Some("amount"));
        assert!(fyrqo::data::safe_key("../x").is_err());
        assert!(fyrqo::data::safe_key(".fyrqo-meta/x").is_err());
        assert!(fyrqo::data::safe_key("a//b").is_err());
        assert!(fyrqo::data::safe_key("a/b.png").is_ok());
    }

    /// The test starts itself again as a process that may write 1000 blocks to a file, as if the disk were full then.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_write_that_the_disk_refuses_half_way_changes_nothing() {
        const LIMITED: &str = "FYRQO_TEST_LIMITED_FILES";
        if let Ok(dir) = std::env::var(LIMITED) {
            let files = FsFiles::new(dir);
            for key in ["a.txt", "new.txt"] {
                let refused = files.put(key, &"x".repeat(5_000_000), Some("image/png")).await.unwrap_err();
                assert!(refused.to_string().contains("File too large"), "{refused}");
            }
            return;
        }
        let dir = Folder::new();
        let files = FsFiles::new(&dir.0);
        files.put("a.txt", "old", Some("text/plain")).await.unwrap();
        let child = std::process::Command::new("sh")
            .args(["-c", r#"trap '' XFSZ; ulimit -f 1000; exec "$0" "$1""#])
            .arg(std::env::current_exe().unwrap())
            .arg("a_write_that_the_disk_refuses_half_way_changes_nothing")
            .env(LIMITED, &dir.0)
            .output()
            .unwrap();
        assert!(child.status.success(), "{}", String::from_utf8_lossy(&child.stdout));
        assert_eq!(files.get_text("a.txt").await.unwrap().as_deref(), Some("old"));
        assert_eq!(dir.type_of("a.txt").as_deref(), Some(r#"{"type":"text/plain"}"#));
        assert_eq!(dir.on_disk(), vec![".fyrqo-meta/a.txt.json", "a.txt"]);
    }

    #[tokio::test]
    async fn a_file_that_cannot_take_its_place_leaves_nothing_behind() {
        let dir = Folder::new();
        let files = FsFiles::new(&dir.0);
        files.put("a/b.txt", "b", None).await.unwrap();
        assert!(files.put("a", "a folder has this name", Some("text/plain")).await.is_err());
        assert!(files.put("a/b.txt/c", "a file has this name", None).await.is_err());
        assert_eq!(dir.on_disk(), vec!["a/b.txt"]);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn of_several_writes_of_a_file_the_last_one_stays_with_its_type() {
        let dir = Folder::new();
        let files = FsFiles::new(&dir.0);
        let long = "x".repeat(300_000);
        // Those that wait are tasks of their own, and tasks can start in any order: once says little.
        for _ in 0..100 {
            let (a, b, c, d) = tokio::join!(
                files.put("a", &long, Some("text/plain")),
                files.put("a", "deleted next", None),
                files.delete("a"),
                files.put("a", "{}", Some("application/json")),
            );
            a.and(b).and(c).and(d).unwrap();
            assert_eq!(files.get_text("a").await.unwrap().as_deref(), Some("{}"));
            assert_eq!(dir.type_of("a").as_deref(), Some(r#"{"type":"application/json"}"#));
        }
    }

    #[tokio::test]
    async fn what_a_crash_left_behind_goes_at_the_start_and_other_files_stay() {
        let dir = Folder::new();
        let temps = dir.0.join(FILES_META_DIR).join("tmp");
        fs::create_dir_all(&temps).unwrap();
        let (left, running) = (Uuid::new_v4().to_string(), Uuid::new_v4().to_string());
        for name in [&left, &running, "README"] {
            fs::write(temps.join(name), "half").unwrap();
        }
        for name in [&left, "README"] {
            let file = fs::File::options().write(true).open(temps.join(name)).unwrap();
            file.set_modified(std::time::SystemTime::now() - 2 * OLD).unwrap();
        }
        let files = FsFiles::new(&dir.0);
        assert!(!temps.join(&left).exists());
        assert!(temps.join(&running).exists() && temps.join("README").exists());
        assert!(files.list("").await.unwrap().is_empty());
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn a_folder_of_the_store_can_be_on_another_disk() {
        use std::os::unix::fs::MetadataExt;
        let (dir, shm) = (Folder::new(), Path::new("/dev/shm"));
        let device = |path: &Path| fs::metadata(path).map(|m| m.dev()).ok();
        if device(shm).is_none() || device(shm) == device(&dir.0) {
            return;
        }
        let disk = Folder(shm.join(format!("fyrqo-files-{}", Uuid::new_v4())));
        fs::create_dir(&disk.0).unwrap();
        std::os::unix::fs::symlink(&disk.0, dir.0.join("uploads")).unwrap();
        let files = FsFiles::new(&dir.0);
        files.put("uploads/a.txt", "one", Some("text/plain")).await.unwrap();
        files.put("uploads/a.txt", "two", Some("text/html")).await.unwrap();
        assert_eq!(files.get_text("uploads/a.txt").await.unwrap().as_deref(), Some("two"));
        assert_eq!(files.list("").await.unwrap(), vec!["uploads/a.txt"]);
        assert_eq!(dir.type_of("uploads/a.txt").as_deref(), Some(r#"{"type":"text/html"}"#));
        assert_eq!(disk.on_disk(), vec!["a.txt"]);
        assert_eq!(fs::read_dir(dir.0.join(FILES_META_DIR).join("tmp")).unwrap().count(), 0);
    }

    #[tokio::test]
    async fn list_leaves_out_a_file_that_is_on_its_way_to_its_place() {
        let dir = Folder::new();
        let files = FsFiles::new(&dir.0);
        files.put("uploads/a.txt", "a", None).await.unwrap();
        fs::write(dir.0.join(format!("uploads/{FILES_META_DIR}-{}", Uuid::new_v4())), "half").unwrap();
        files.put("uploads/.fyrqo-meta-notes", "a name of the app", None).await.unwrap();
        assert_eq!(files.list("").await.unwrap(), vec!["uploads/.fyrqo-meta-notes", "uploads/a.txt"]);
    }
}
