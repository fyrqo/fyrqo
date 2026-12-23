//! What the build found. The Fyrqo CLI reads the source of an app's crates without compiling it, and writes the code
//! that calls what Fyrqo's attributes stand on. A function it did not find would be missing from the app with nothing to
//! say so. The CLI therefore lists what it found, and an attribute that is not on the list stops the compiler.

use proc_macro2::TokenStream;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, PoisonError};
use syn::ext::IdentExt;

/// The variable that says where the list is: `ENV_RUST_FOUND` of `packages/fyrqo/src/config/defaults/hosts.ts`
/// (`scripts/defaults.test.ts` keeps them the same). The CLI sets it for its own builds. `cargo check` and an editor
/// have no list, and nothing is compared.
const ENV_RUST_FOUND: &str = "FYRQO_RUST_FOUND";

/// What the list has of the crate being compiled, less what its attributes took. None without a list, and for a crate
/// that is not one of the app's.
static LEFT: LazyLock<Mutex<Option<Vec<String>>>> = LazyLock::new(|| {
    let path = |name: &str| std::env::var_os(name).map(PathBuf::from);
    let list = path(ENV_RUST_FOUND).and_then(|file| std::fs::read_to_string(file).ok());
    Mutex::new(list.zip(path("CARGO_MANIFEST_DIR")).and_then(|(list, dir)| of_crate(&list, &dir)))
});

/// The lines `export slugify` below the line `crate <folder>` of a crate (`foundList` in
/// `packages/fyrqo/src/cli/crates.ts`).
fn of_crate(list: &str, dir: &Path) -> Option<Vec<String>> {
    let dir = dir.canonicalize().ok()?;
    let folder = |line: &str| line.strip_prefix("crate ").map(PathBuf::from);
    let mut lines = list.lines();
    lines.find(|line| folder(line).and_then(|d| d.canonicalize().ok()).is_some_and(|d| d == dir))?;
    Some(lines.take_while(|line| folder(line).is_none()).map(str::to_string).collect())
}

/// Takes one `<mark> <name>` off the list. False when none is left.
fn take(left: &mut Option<Vec<String>>, entry: &str) -> bool {
    let Some(left) = left else { return true };
    let at = left.iter().position(|line| line == entry);
    at.map(|i| left.swap_remove(i)).is_some()
}

/// Nothing when the build found this `#[fyrqo::<mark>]`, else the error that stops the compiler at its item.
pub fn check(mark: &str, item: &syn::Ident) -> TokenStream {
    let name = item.unraw();
    if take(&mut LEFT.lock().unwrap_or_else(PoisonError::into_inner), &format!("{mark} {name}")) {
        return TokenStream::new();
    }
    let message = format!(
        "the build did not find `{name}`, so the app would be without it. Fyrqo reads the `.rs` files beside and below \
         the crate's `lib.rs`: write it in one of them, with `#[fyrqo::{mark}]` on it. A macro, `include!` or another \
         name for the `fyrqo` crate hides it"
    );
    syn::Error::new(item.span(), message).to_compile_error()
}

#[cfg(test)]
mod tests {
    use super::{of_crate, take};
    use std::path::Path;

    #[test]
    fn a_crate_has_its_own_part_of_the_list() {
        let here = Path::new(env!("CARGO_MANIFEST_DIR"));
        let (src, tests) = (here.join("src"), here.join("tests"));
        let list = format!(
            "crate {}\nexport slugify\napi item\ncrate {}\ncrate {}\nplugin tenant\n",
            src.display(),
            here.join("src").join("..").display(),
            tests.display(),
        );
        let lines = |of: &[&str]| Some(of.iter().map(|l| (*l).to_string()).collect::<Vec<_>>());
        assert_eq!(of_crate(&list, &src), lines(&["export slugify", "api item"]));
        assert_eq!(of_crate(&list, here), lines(&[]), "a crate of the app in which nothing was found");
        assert_eq!(of_crate(&list, &tests), lines(&["plugin tenant"]));
        assert_eq!(of_crate(&list, &tests.join("fixtures")), None, "no crate of the app");
        assert_eq!(of_crate(&list, &here.join("missing")), None);
    }

    #[test]
    fn each_line_counts_for_one_attribute() {
        let mut left = Some(vec!["export a".to_string(), "api a".to_string(), "export a".to_string()]);
        assert!(take(&mut left, "export a"));
        assert!(take(&mut left, "export a"));
        assert!(!take(&mut left, "export a"));
        assert!(take(&mut left, "api a"));
        assert!(!take(&mut left, "api b"));
        assert!(take(&mut None, "api b"), "nothing to compare with");
    }
}
