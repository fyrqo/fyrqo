//! The answers with small files that are asked for again. The disk says at each request whether a file is still the one
//! that was read, which is far less than to open and read it, and needs no other thread.

use super::WholeFile;
use bytes::Bytes;
use fyrqo::{Body, Response};
use http::HeaderMap;
use std::collections::HashMap;
use std::fs::Metadata;
use std::path::Path;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// All of them take up to this part of the memory that the server may use: 32 MiB of 2 GiB.
const PART: u64 = 64;
/// How much where the system does not say what that is.
const UNKNOWN: u64 = 32 * 1024 * 1024;
/// About what one takes besides its bytes.
const BESIDE: usize = 1024;
/// A file that has just changed may change again without another time on it: the clocks of some disks count in seconds.
const SETTLED: Duration = if cfg!(test) { Duration::from_millis(40) } else { Duration::from_secs(3) };
/// A look at the disk that takes longer held a thread that others wait for.
const LATE: Duration = Duration::from_millis(2);
/// How much one such look counts, where each other one takes 1 off, and how much is too much. A busy machine may stop a
/// thread in the middle of any look; only a slow disk makes several of a hundred late.
const LATE_COUNTS: u32 = 100;
const TOO_LATE: u32 = 3 * LATE_COUNTS;
/// For so long a slow disk is then asked from the threads that may wait.
const REST: Duration = Duration::from_secs(60);

/// Which version of which file: any change to it changes this, also one that keeps its size and its date.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Version {
    file: (u64, u64),
    size: u64,
    /// When its date was set, and when anything of it changed last: in nanoseconds.
    times: (i128, i128),
}

impl Version {
    /// `None` where the system does not say when a file changed last.
    #[cfg(unix)]
    #[allow(clippy::unnecessary_wraps)]
    pub fn of(meta: &Metadata) -> Option<Version> {
        use std::os::unix::fs::MetadataExt;
        let time = |seconds: i64, rest: i64| i128::from(seconds) * 1_000_000_000 + i128::from(rest);
        Some(Version {
            file: (meta.dev(), meta.ino()),
            size: meta.size(),
            times: (time(meta.mtime(), meta.mtime_nsec()), time(meta.ctime(), meta.ctime_nsec())),
        })
    }
    #[cfg(not(unix))]
    pub fn of(_: &Metadata) -> Option<Version> {
        None
    }

    /// Whether it changed last at least so long ago.
    fn is_older_than(&self, age: Duration) -> bool {
        let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
        self.times.1 + age.as_nanos().cast_signed() < now.as_nanos().cast_signed()
    }
}

/// On the answer with a file that may be kept.
#[derive(Clone)]
pub(super) struct Keep(pub Version);

struct One {
    version: Version,
    headers: HeaderMap,
    bytes: Bytes,
    file: WholeFile,
}

#[derive(Default)]
struct Files {
    /// By the path of the request, as it was sent.
    all: HashMap<Box<str>, One>,
    size: usize,
}

/// What a file takes that is kept for `path`.
fn size_of(path: &str, bytes: &Bytes) -> usize {
    bytes.len() + path.len() + BESIDE
}

impl Files {
    fn remove(&mut self, path: &str) {
        if let Some(one) = self.all.remove(path) {
            self.size -= size_of(path, &one.bytes);
        }
    }
}

/// Each thread has its own (`fyrqo::near`), so none waits for another.
pub(crate) struct Kept {
    near: Box<[Mutex<Files>]>,
    /// The bytes that each thread may keep.
    most: usize,
    late: AtomicU32,
    /// Until when nothing is taken from here, in milliseconds after `began`.
    rests: AtomicU64,
    began: Instant,
}

impl Default for Kept {
    fn default() -> Kept {
        Kept::within(crate::capacity::memory())
    }
}

fn millis(time: Duration) -> u64 {
    u64::try_from(time.as_millis()).unwrap_or(u64::MAX)
}

impl Kept {
    /// For a server that may use so much memory; 0: nobody knows.
    fn within(memory: u64) -> Kept {
        let near: Box<[_]> = (0..fyrqo::near::copies()).map(|_| Mutex::default()).collect();
        let all = if memory == 0 { UNKNOWN } else { memory / PART };
        let most = usize::try_from(all).unwrap_or(usize::MAX) / near.len();
        Kept { near, most, late: AtomicU32::new(0), rests: AtomicU64::new(0), began: Instant::now() }
    }

    fn here(&self) -> MutexGuard<'_, Files> {
        self.near[fyrqo::near::place() % self.near.len()].lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The answer to a GET for all of the file at `path`, when it was kept and the disk has no other one by now.
    pub fn get(&self, path: &str) -> Option<Response> {
        if self.is_resting() {
            return None;
        }
        let mut files = self.here();
        let one = files.all.get(path)?;
        if self.version_of(&one.file.path) != Some(one.version) {
            files.remove(path);
            return None;
        }
        let mut answer = Response::new(Body::Full(one.bytes.clone()));
        *answer.headers_mut() = one.headers.clone();
        answer.extensions_mut().insert(one.file.clone());
        Some(answer)
    }

    fn version_of(&self, file: &Path) -> Option<Version> {
        let asked = Instant::now();
        let version = std::fs::metadata(file).ok().and_then(|meta| Version::of(&meta));
        self.took(asked.elapsed());
        version
    }

    fn took(&self, time: Duration) {
        let late = self.late.load(Ordering::Relaxed);
        if time > LATE {
            self.late.store(late + LATE_COUNTS, Ordering::Relaxed);
            if late + LATE_COUNTS >= TOO_LATE {
                self.late.store(0, Ordering::Relaxed);
                self.rests.store(self.now() + millis(REST), Ordering::Relaxed);
            }
        } else if late > 0 {
            self.late.store(late - 1, Ordering::Relaxed);
        }
    }

    fn is_resting(&self) -> bool {
        let until = self.rests.load(Ordering::Relaxed);
        until > 0 && self.now() < until
    }

    fn now(&self) -> u64 {
        millis(self.began.elapsed())
    }

    /// Keeps an answer that says it may be.
    pub fn keep(&self, path: &str, answer: &mut Response) {
        let Some(Keep(version)) = answer.extensions_mut().remove::<Keep>() else { return };
        let (Some(file), Body::Full(bytes)) = (answer.extensions().get::<WholeFile>(), answer.body()) else { return };
        let (size, most) = (size_of(path, bytes), self.most);
        if self.is_resting() || size > most / 4 || !version.is_older_than(SETTLED) {
            return;
        }
        let one = One { version, headers: answer.headers().clone(), bytes: bytes.clone(), file: file.clone() };
        let mut files = self.here();
        files.remove(path);
        // Those that are asked for come again.
        if files.size + size > most {
            *files = Files::default();
        }
        files.size += size;
        files.all.insert(path.into(), one);
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::files::{Names, serve_file};
    use crate::options::StaticOptions;
    use http::Method;
    use std::path::PathBuf;

    struct Folder(PathBuf, StaticOptions, Kept);

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    impl Folder {
        fn new(name: &str) -> Folder {
            let dir = std::env::temp_dir().join(format!("fyrqo-kept-{name}-{}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            let options = serde_json::json!({ "dir": dir });
            Folder(dir, serde_json::from_value(options).unwrap(), Kept::default())
        }

        fn write(&self, name: &str, text: &str) {
            std::fs::write(self.0.join(name), text).unwrap();
        }

        /// The text at `path` as a server answers, and whether it was kept.
        async fn ask(&self, path: &str) -> (Option<String>, bool) {
            let kept = self.2.get(path);
            let was_kept = kept.is_some();
            let page = |_: &str| None;
            let read = async {
                let none = HeaderMap::new();
                serve_file(&Method::GET, path, "", &none, (&self.1, Some(&Names::default())), &page).await
            };
            let mut fresh = read.await;
            if let (Some(kept), Some(fresh)) = (&kept, &mut fresh) {
                fresh.extensions_mut().remove::<Keep>();
                assert_eq!(format!("{:?}", kept.headers()), format!("{:?}", fresh.headers()));
                assert_eq!(kept.status(), fresh.status());
            }
            let mut answer = kept.or(fresh);
            if let Some(answer) = &mut answer {
                self.2.keep(path, answer);
            }
            let Some(answer) = answer else { return (None, was_kept) };
            let bytes = answer.into_body().bytes(None).await.unwrap();
            (Some(String::from_utf8(bytes.to_vec()).unwrap()), was_kept)
        }
    }

    async fn settle() {
        tokio::time::sleep(Duration::from_millis(80)).await;
    }

    #[tokio::test]
    async fn a_file_is_kept_until_anything_of_it_changes() {
        let folder = Folder::new("changes");
        let text = |text: &str| Some(text.to_string());
        folder.write("a.txt", "one");
        // One that has just been written may be written again within the same tick of the clock.
        assert_eq!(folder.ask("/a.txt").await, (text("one"), false));
        assert_eq!(folder.ask("/a.txt").await, (text("one"), false));
        settle().await;
        assert_eq!(folder.ask("/a.txt").await, (text("one"), false));
        assert_eq!(folder.ask("/a.txt").await, (text("one"), true));
        // As large, and with the date of the first.
        let (file, other) = (folder.0.join("a.txt"), folder.0.join("b.txt"));
        let date = std::fs::metadata(&file).unwrap().modified().unwrap();
        folder.write("a.txt", "two");
        std::fs::File::options().write(true).open(&file).unwrap().set_modified(date).unwrap();
        assert_eq!(folder.ask("/a.txt").await, (text("two"), false));
        settle().await;
        assert_eq!((folder.ask("/a.txt").await.1, folder.ask("/a.txt").await.1), (false, true));
        // Another file in its place.
        folder.write("b.txt", "six");
        std::fs::File::options().write(true).open(&other).unwrap().set_modified(date).unwrap();
        std::fs::rename(&other, &file).unwrap();
        assert_eq!(folder.ask("/a.txt").await, (text("six"), false));
        settle().await;
        assert_eq!((folder.ask("/a.txt").await.1, folder.ask("/a.txt").await.1), (false, true));
        std::fs::remove_file(&file).unwrap();
        assert_eq!(folder.ask("/a.txt").await, (None, false));
        assert!(folder.2.here().all.is_empty() && folder.2.here().size == 0);
    }

    #[tokio::test]
    async fn they_take_no_more_than_their_share_of_memory() {
        assert_eq!((Kept::within(0).most, Kept::within(64 << 30).most), {
            let threads = fyrqo::near::copies();
            ((32 << 20) / threads, (1 << 30) / threads)
        });
        let mut folder = Folder::new("share");
        folder.2 = Kept::within(PART * 1_000_000 * fyrqo::near::copies() as u64);
        let most = 1_000_000;
        let large = "x".repeat(60_000);
        for i in 0..40 {
            folder.write(&format!("{i}.txt"), &large);
        }
        settle().await;
        for i in 0..40 {
            folder.ask(&format!("/{i}.txt")).await;
            let files = folder.2.here();
            let held: usize = files.all.iter().map(|(path, one)| size_of(path, &one.bytes)).sum();
            assert!(held == files.size && held <= most, "{held} {} {most}", files.size);
        }
    }

    #[tokio::test]
    async fn only_a_disk_that_is_slow_again_and_again_is_left_alone_for_a_while() {
        let folder = Folder::new("slow");
        folder.write("a.txt", "one");
        settle().await;
        assert_eq!((folder.ask("/a.txt").await.1, folder.ask("/a.txt").await.1), (false, true));
        let kept = &folder.2;
        // A machine that stops a thread now and then.
        for _ in 0..20 {
            kept.took(LATE * 2);
            (0..100).for_each(|_| kept.took(LATE / 2));
        }
        assert!(folder.ask("/a.txt").await.1);
        (0..3).for_each(|_| kept.took(LATE * 2));
        assert_eq!((folder.ask("/a.txt").await.1, folder.ask("/a.txt").await.1), (false, false));
        // The time is over.
        kept.rests.store(1, Ordering::Relaxed);
        assert!(folder.ask("/a.txt").await.1);
    }
}
