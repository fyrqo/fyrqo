//! `fyrqo::routes!()`: includes the route types `fyrqo sync` writes to `.fyrqo/rust/routes.rs`. Also the paths
//! `#[fyrqo::api]` takes.
//!
//! `.fyrqo` is the app's work folder (`workDir` in `fyrqo.config.ts`). An app that moves it says where in
//! `FYRQO_WORK_DIR`: the Fyrqo CLI sets it for its own builds, and `[env]` in `.cargo/config.toml` sets it for
//! `cargo check` and the editor.

use proc_macro2::{Span, TokenStream};
use quote::quote;

/// The work folder's name, and the variable that overrides it: `WORK_DIR` and `ENV_WORK_DIR` of
/// `packages/fyrqo/src/config/defaults.ts` (a proc-macro crate cannot depend on the `fyrqo` crate's defaults;
/// `scripts/defaults.test.ts` keeps them the same).
const WORK_DIR: &str = ".fyrqo";
const ENV_WORK_DIR: &str = "FYRQO_WORK_DIR";

/// A file `fyrqo sync` wrote in the work folder's `rust/`: in `FYRQO_WORK_DIR` when it is set (an absolute path,
/// or one found by walking up from the crate being compiled), else in the nearest `.fyrqo`.
pub fn generated(file: &str) -> Option<String> {
    let start = std::env::var("CARGO_MANIFEST_DIR").map(std::path::PathBuf::from).unwrap_or_default();
    let dir = std::env::var(ENV_WORK_DIR).ok().filter(|d| !d.is_empty()).unwrap_or_else(|| WORK_DIR.to_string());
    find(&start, std::path::Path::new(&dir), file).and_then(|p| p.to_str().map(str::to_string))
}

/// `rust/<file>` in the work folder `dir`: there when `dir` is absolute, else in the nearest folder of that name
/// at or above `start`.
fn find(start: &std::path::Path, dir: &std::path::Path, file: &str) -> Option<std::path::PathBuf> {
    if dir.is_absolute() {
        return Some(dir.join("rust").join(file)).filter(|p| p.is_file());
    }
    start.ancestors().map(|d| d.join(dir).join("rust").join(file)).find(|p| p.is_file())
}

/// `include!` of `rust/routes.rs` in the work folder.
pub fn include(input: TokenStream) -> TokenStream {
    if !input.is_empty() {
        return syn::Error::new(Span::call_site(), "routes!() takes no arguments").to_compile_error();
    }
    match generated("routes.rs") {
        Some(path) => quote!(include!(#path);),
        None => quote!(::std::compile_error!(
            "fyrqo::routes!: .fyrqo/rust/routes.rs not found; run `fyrqo sync` (it is written from src/routes)"
        );),
    }
}

/// Whether `#[fyrqo::api]` takes a path: static segments, required `[name]` parameters, and route groups by their
/// folder, `(app)`. The build's scan of the crate checks the same (`isRoutePath` in
/// `packages/fyrqo/src/cli/crates.ts`): the cases in `tests/fixtures/route-paths.txt` hold both to it.
pub fn is_route_path(path: &str) -> bool {
    path == "/" || path.strip_prefix('/').is_some_and(|rest| rest.split('/').all(is_segment))
}

fn is_segment(segment: &str) -> bool {
    let word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    let inside = |open: char, close: char| segment.strip_prefix(open).and_then(|s| s.strip_suffix(close));
    if let Some(name) = inside('[', ']') {
        return !name.starts_with(|c: char| c.is_ascii_digit()) && !name.is_empty() && name.chars().all(word);
    }
    if let Some(name) = inside('(', ')') {
        return !name.is_empty() && !name.contains(['(', ')', '"', '\\']);
    }
    segment.starts_with(|c: char| c != '.') && segment.chars().all(|c| word(c) || c == '-' || c == '.')
}

#[cfg(test)]
mod tests {
    use super::{find, is_route_path};
    use std::path::Path;

    #[test]
    fn the_paths_of_an_endpoint_are_those_the_build_reads() {
        let cases = include_str!("../tests/fixtures/route-paths.txt").lines().filter(|l| !l.starts_with('#'));
        let mut checked = 0;
        for line in cases {
            let (sign, path) = line.split_at(1);
            assert_eq!(is_route_path(path.trim_start()), sign == "+", "{line}");
            checked += 1;
        }
        assert!(checked > 20);
    }

    #[test]
    fn the_generated_rust_is_found_in_the_work_folder() {
        let root = std::env::temp_dir().join(format!("fyrqo-macros-{}", std::process::id()));
        let krate = root.join("app").join("server");
        let write = |dir: &Path| {
            std::fs::create_dir_all(dir.join("rust")).unwrap();
            std::fs::write(dir.join("rust").join("routes.rs"), "").unwrap();
        };
        std::fs::create_dir_all(&krate).unwrap();
        write(&root.join("app").join(".fyrqo"));
        write(&root.join("app").join("var").join("fyrqo"));
        write(&root.join("elsewhere"));

        // The default: the nearest `.fyrqo` above the crate.
        let found = find(&krate, Path::new(".fyrqo"), "routes.rs");
        assert_eq!(found, Some(root.join("app").join(".fyrqo").join("rust").join("routes.rs")));
        // A work folder the app moved, named relative to the app.
        let found = find(&krate, Path::new("var/fyrqo"), "routes.rs");
        assert_eq!(found, Some(root.join("app").join("var").join("fyrqo").join("rust").join("routes.rs")));
        // An absolute one, as the Fyrqo CLI and `relative = true` in `.cargo/config.toml` give it.
        let found = find(&krate, &root.join("elsewhere"), "routes.rs");
        assert_eq!(found, Some(root.join("elsewhere").join("rust").join("routes.rs")));
        // Not written yet: the macro's error says to run `fyrqo sync`.
        assert_eq!(find(&krate, Path::new(".fyrqo"), "bindings.rs"), None);
        assert_eq!(find(&krate, &root.join("missing"), "routes.rs"), None);

        std::fs::remove_dir_all(&root).unwrap();
    }
}
