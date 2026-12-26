//! What a program beside the server writes to standard error. After a call that may have written something it writes a mark:
//! what stands before one is of calls that are over, and is shown. What follows is of the call that it has, and can be
//! why it stops. `packages/fyrqo/src/serve/said.ts` does the same for JavaScript.

use fyrqo::defaults as d;
use std::sync::{Arc, Mutex, PoisonError};
use tokio::io::AsyncReadExt;
use tokio::process::ChildStderr;
use tokio::task::JoinHandle;

pub(super) struct Said {
    kept: Arc<Mutex<Kept>>,
    reader: JoinHandle<()>,
}

impl Said {
    pub fn of(mut stderr: ChildStderr) -> Said {
        let kept = Arc::new(Mutex::new(Kept::default()));
        let to = kept.clone();
        let reader = tokio::spawn(async move {
            let mut read = Vec::with_capacity(4096);
            while stderr.read_buf(&mut read).await.is_ok_and(|size| size > 0) {
                let over = to.lock().unwrap_or_else(PoisonError::into_inner).add(&read);
                read.clear();
                if !over.is_empty() {
                    eprint!("{over}");
                }
            }
        });
        Said { kept, reader }
    }

    /// What has not been shown, once the program has ended. Another one that it started can hold its standard error open:
    /// nobody waits long for that.
    pub async fn rest(self) -> String {
        let _ = tokio::time::timeout(super::runner::LAST_WORDS, self.reader).await;
        let kept = std::mem::take(&mut *self.kept.lock().unwrap_or_else(PoisonError::into_inner));
        String::from_utf8_lossy(&kept.0).into_owned()
    }
}

/// What has not been shown yet: at most [`d::DUORYN_SAID`] bytes.
#[derive(Default)]
struct Kept(Vec<u8>);

impl Kept {
    /// Adds what was read, and gives what is to be shown now.
    fn add(&mut self, read: &[u8]) -> String {
        let mark = d::DUORYN_MARK.as_bytes();
        // The mark can come in two pieces.
        let from = (self.0.len() + 1).saturating_sub(mark.len());
        self.0.extend_from_slice(read);
        let mut over = String::new();
        if let Some(at) = self.0[from..].windows(mark.len()).rposition(|part| part == mark) {
            over = self.take(from + at + mark.len()).replace(d::DUORYN_MARK, "");
        }
        let most = usize::try_from(d::DUORYN_SAID).unwrap_or(usize::MAX);
        if self.0.len() > most {
            // The older half and more, so that this is not done again for each line.
            over.push_str(&self.take(self.cut(self.0.len() - most / 2)));
        }
        over
    }

    fn take(&mut self, size: usize) -> String {
        String::from_utf8_lossy(&self.0.drain(..size).collect::<Vec<u8>>()).into_owned()
    }

    /// The last place up to `newest` that is between two lines. In a line that is longer than all of this it is one
    /// between two characters.
    fn cut(&self, newest: usize) -> usize {
        if let Some(line) = self.0[..newest].iter().rposition(|&byte| byte == b'\n') {
            return line + 1;
        }
        let inside = |at: &usize| self.0.get(*at).is_some_and(|byte| byte & 0xC0 == 0x80);
        // A character has at most four bytes. More than that is no text.
        (newest.saturating_sub(3)..=newest).rev().find(|at| !inside(at)).unwrap_or(newest)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_mark_can_come_in_two_pieces() {
        let mut kept = Kept::default();
        assert_eq!(kept.add(b"careful\n\x01"), "");
        assert_eq!(kept.add(b"\nnow"), "careful\n");
        assert_eq!(kept.add(b"\x01\nagain\x01\nrest"), "nowagain");
        assert_eq!(kept.0, b"rest");
    }

    #[test]
    fn a_lot_is_shown_as_it_comes_and_nothing_is_lost() {
        let most = usize::try_from(d::DUORYN_SAID).unwrap();
        // With lines, and one line without an end, whose characters have four bytes.
        for unit in ["line \u{1F600}\n", "\u{1F600}"] {
            let all = unit.repeat(4_000_000 / unit.len());
            let (mut kept, mut shown, mut times) = (Kept::default(), String::new(), 0);
            for piece in all.as_bytes().chunks(4093) {
                let over = kept.add(piece);
                times += usize::from(!over.is_empty());
                assert!(!unit.ends_with('\n') || over.is_empty() || over.ends_with('\n'));
                shown.push_str(&over);
                assert!(kept.0.len() <= most);
            }
            assert!(times <= 2 * all.len() / most, "shown {times} times");
            assert!(kept.0.len() >= most / 2 - 8);
            shown.push_str(&String::from_utf8(kept.0).unwrap());
            assert!(shown == all);
        }
    }
}
