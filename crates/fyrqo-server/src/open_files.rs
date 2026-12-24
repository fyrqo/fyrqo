//! How many files a process may have open, its connections among them. Linux starts a program with 1024, for old programs
//! that can't take more, and lets each raise that up to a second limit. The runtimes of Node, Bun and Go do.

/// Raises the limit as far as the system lets this process.
pub(crate) fn raise() {
    #[cfg(all(
        target_pointer_width = "64",
        any(target_os = "linux", target_vendor = "apple"),
        not(target_arch = "mips64")
    ))]
    os::raise();
}

#[cfg(all(
    target_pointer_width = "64",
    any(target_os = "linux", target_vendor = "apple"),
    not(target_arch = "mips64")
))]
mod os {
    use std::ffi::c_int;

    /// `struct rlimit`.
    #[repr(C)]
    struct Limit {
        now: u64,
        most: u64,
    }

    /// `RLIMIT_NOFILE`.
    const FILES: c_int = if cfg!(target_vendor = "apple") { 8 } else { 7 };

    unsafe extern "C" {
        fn getrlimit(what: c_int, limit: *mut Limit) -> c_int;
        fn setrlimit(what: c_int, limit: *const Limit) -> c_int;
    }

    pub fn raise() {
        let mut limit = Limit { now: 0, most: 0 };
        // SAFETY: the first call fills in the two numbers it is given room for, and the second one reads them.
        unsafe {
            if getrlimit(FILES, &raw mut limit) == 0 && limit.now < limit.most {
                // macOS may say "no limit", and still takes no more than `OPEN_MAX`.
                limit.now =
                    if cfg!(target_vendor = "apple") { limit.now.max(limit.most.min(10_240)) } else { limit.most };
                setrlimit(FILES, &raw const limit);
            }
        }
    }
}
