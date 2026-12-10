//! `fyrqo::routes!()`: includes the route types `fyrqo sync` writes to `.fyrqo/rust/routes.rs`.

use proc_macro2::{Span, TokenStream};
use quote::quote;

/// `include!` of `.fyrqo/rust/routes.rs`, found by walking up from the crate being compiled.
pub fn include(input: TokenStream) -> TokenStream {
    if !input.is_empty() {
        return syn::Error::new(Span::call_site(), "routes!() takes no arguments").to_compile_error();
    }
    let start = std::env::var("CARGO_MANIFEST_DIR").map(std::path::PathBuf::from).unwrap_or_default();
    let found = start.ancestors().map(|d| d.join(".fyrqo").join("rust").join("routes.rs")).find(|p| p.is_file());
    match found.and_then(|p| p.to_str().map(str::to_string)) {
        Some(path) => quote!(include!(#path);),
        None => quote!(::std::compile_error!(
            "fyrqo::routes!: .fyrqo/rust/routes.rs not found; run `fyrqo sync` (it is written from src/routes)"
        );),
    }
}
