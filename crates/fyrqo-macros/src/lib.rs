//! `#[fyrqo::export]`: makes a function callable from TypeScript.
//!
//! The function is kept as written. Next to it, the macro generates
//! `__fyrqo_export_<name>(args: Vec<serde_json::Value>)`, a JSON-in/JSON-out wrapper that the
//! Node-API addon (dev and the TS runtime), the Wasm build (edge) and compiled TS (the Rust
//! runtime) all call. Arguments and results go through serde, so any `Deserialize` argument
//! and `Serialize` result works. `async fn` and `Result<T, E: Display>` returns are supported.

use proc_macro::TokenStream;
use quote::{format_ident, quote};
use syn::{FnArg, ItemFn, Pat, ReturnType, Type, parse_macro_input};

fn is_result(ret: &ReturnType) -> bool {
    match ret {
        ReturnType::Type(_, ty) => match ty.as_ref() {
            Type::Path(p) => p.path.segments.last().is_some_and(|s| s.ident == "Result"),
            _ => false,
        },
        ReturnType::Default => false,
    }
}

#[proc_macro_attribute]
pub fn export(_attr: TokenStream, item: TokenStream) -> TokenStream {
    let f = parse_macro_input!(item as ItemFn);
    let name = &f.sig.ident;
    let wrapper = format_ident!("__fyrqo_export_{}", name);
    let mut binds = Vec::new();
    let mut call_args = Vec::new();
    for (i, input) in f.sig.inputs.iter().enumerate() {
        let FnArg::Typed(pt) = input else {
            return syn::Error::new_spanned(input, "#[fyrqo::export] functions take no `self`")
                .to_compile_error()
                .into();
        };
        if !matches!(pt.pat.as_ref(), Pat::Ident(_) | Pat::Wild(_)) {
            return syn::Error::new_spanned(&pt.pat, "use a plain name for #[fyrqo::export] arguments")
                .to_compile_error()
                .into();
        }
        let var = format_ident!("__a{}", i);
        // `&str` / `&T` arguments: deserialize an owned value, pass a reference.
        let (owned, by_ref) = match pt.ty.as_ref() {
            Type::Reference(r) => {
                let inner = &r.elem;
                let is_str = matches!(inner.as_ref(), Type::Path(p) if p.path.is_ident("str"));
                (if is_str { quote!(::std::string::String) } else { quote!(#inner) }, true)
            }
            ty => (quote!(#ty), false),
        };
        binds.push(quote! {
            let #var: #owned = ::fyrqo::serde_json::from_value(
                __args.get(#i).cloned().unwrap_or(::fyrqo::serde_json::Value::Null),
            )
            .map_err(|e| ::std::format!("{}: argument {}: {}", ::std::stringify!(#name), #i + 1, e))?;
        });
        call_args.push(if by_ref { quote!(&#var) } else { quote!(#var) });
    }
    let awaited = if f.sig.asyncness.is_some() { quote!(.await) } else { quote!() };
    let unwrap = if is_result(&f.sig.output) { quote!(.map_err(|e| e.to_string())?) } else { quote!() };
    let expanded = quote! {
        #f

        #[doc(hidden)]
        #[allow(clippy::all, unused_mut)]
        pub fn #wrapper(
            __args: ::std::vec::Vec<::fyrqo::serde_json::Value>,
        ) -> ::fyrqo::BoxFuture<'static, ::std::result::Result<::fyrqo::serde_json::Value, ::std::string::String>> {
            ::std::boxed::Box::pin(async move {
                #(#binds)*
                let __out = #name(#(#call_args),*) #awaited #unwrap;
                ::fyrqo::serde_json::to_value(&__out).map_err(|e| e.to_string())
            })
        }
    };
    expanded.into()
}
