//! `#[fyrqo::export]`: makes a function callable from TypeScript. `#[fyrqo::before]` and `#[fyrqo::after]` do the
//! same for hooks, and `#[fyrqo::plugin]` makes a plugin's Rust half (RFC 0031).
//! `#[fyrqo::api]` also registers a typed JSON endpoint through the app's route scan (RFC 0036).
//!
//! The function is kept as written. Next to it, the macro generates
//! `__fyrqo_export_<name>(args: Vec<serde_json::Value>)`, a JSON-in/JSON-out wrapper that the
//! Node-API addon (dev and the TS runtime), the Wasm build (edge) and compiled TS (the Rust
//! runtime) all call. Arguments and results go through serde, so any `Deserialize` argument
//! and `Serialize` result works. `async fn` and `Result<T, E: Display>` returns are supported.
//! A first parameter `ctx: &fyrqo::Ctx` is not an argument: it receives
//! [`Ctx::detached()`](../fyrqo/struct.Ctx.html), with the platform of the request it is called for and its bindings.
//! In an endpoint (`#[fyrqo::api]`) that answers a request it is that request's own context (RFC 0045 §8): the macro
//! adds `__fyrqo_api_<name>(ctx, args)` for those calls, which also keeps the error of a `Result<T, fyrqo::Error>`.
//!
//! `fyrqo_worker::bindings!()` includes the typed Cloudflare bindings `fyrqo sync` writes to
//! `.fyrqo/rust/bindings.rs`, so the app's own crate is never edited.

use proc_macro::TokenStream;
use quote::{format_ident, quote};
use syn::{FnArg, ItemFn, Pat, ReturnType, Type, parse_macro_input};

mod data;
mod found;
mod routes;

/// `#[derive(fyrqo::Data)]`: implements `fyrqo::Data`, the exact TypeScript type and JSON Schema
/// of the type's serde JSON form (it reads the `#[serde(...)]` attributes).
#[proc_macro_derive(Data, attributes(serde))]
pub fn derive_data(input: TokenStream) -> TokenStream {
    let item = parse_macro_input!(input as syn::DeriveInput);
    data::expand(&item).unwrap_or_else(syn::Error::into_compile_error).into()
}

/// `fyrqo::routes!();`: includes `.fyrqo/rust/routes.rs` (written by `fyrqo sync` from
/// `src/routes`): one type per route, with its params struct and `href`.
#[proc_macro]
pub fn routes(input: TokenStream) -> TokenStream {
    routes::include(input.into()).into()
}

fn is_result(ret: &ReturnType) -> bool {
    match ret {
        ReturnType::Type(_, ty) => match ty.as_ref() {
            Type::Path(p) => p.path.segments.last().is_some_and(|s| s.ident == "Result"),
            _ => false,
        },
        ReturnType::Default => false,
    }
}

/// `&Ctx` / `&fyrqo::Ctx`: the platform context parameter.
fn is_ctx(ty: &Type) -> bool {
    match ty {
        Type::Reference(r) => {
            matches!(r.elem.as_ref(), Type::Path(p) if p.path.segments.last().is_some_and(|s| s.ident == "Ctx"))
        }
        _ => false,
    }
}

/// `EXPORT_WRAPPER_PREFIX` of `packages/fyrqo/src/config/defaults.ts` (a proc-macro crate cannot depend on the
/// `fyrqo` crate's defaults; `scripts/defaults.test.ts` keeps them the same).
const EXPORT_WRAPPER_PREFIX: &str = "__fyrqo_export_";
/// `API_WRAPPER_PREFIX` of the same file, kept the same by the same test.
const API_WRAPPER_PREFIX: &str = "__fyrqo_api_";

/// The `status = 201` of an endpoint: the status of its success.
fn success_status(input: syn::parse::ParseStream<'_>) -> syn::Result<syn::LitInt> {
    let name: syn::Ident = input.parse()?;
    if name != "status" {
        return Err(syn::Error::new(name.span(), "expected `status = 201`, the status of a success"));
    }
    input.parse::<syn::Token![=]>()?;
    let status: syn::LitInt = input.parse()?;
    if !status.base10_parse::<u16>().is_ok_and(|n| (200..=204).contains(&n)) {
        return Err(syn::Error::new(
            status.span(),
            "the status of a success is 200 to 204: for another answer, return `Err(fyrqo::error(404, \"…\"))` or \
             `Err(fyrqo::redirect(\"/login\", 303))`",
        ));
    }
    Ok(status)
}

/// Whether a function gives nothing to its caller: `()`, or a `Result` of it.
fn gives_nothing(ret: &ReturnType) -> bool {
    let ReturnType::Type(_, ty) = ret else { return true };
    let unit = |ty: &Type| matches!(ty, Type::Tuple(t) if t.elems.is_empty());
    let Type::Path(p) = ty.as_ref() else { return unit(ty) };
    let Some(last) = p.path.segments.last().filter(|s| s.ident == "Result") else { return false };
    let syn::PathArguments::AngleBracketed(args) = &last.arguments else { return false };
    matches!(args.args.first(), Some(syn::GenericArgument::Type(ty)) if unit(ty))
}

/// Publish a JSON endpoint. Fyrqo reads the verb and path at build time and
/// generates an ordinary validated route that calls the same wrapper as TS.
///
/// The path has static segments, `[name]` parameters and route groups, `(app)`, which are not in the URL. The layouts
/// of the `src/routes` folder with this URL cover the endpoint.
///
/// `#[fyrqo::api(POST, "/items", status = 201)]` sets the status of a success, 200 to 204. A leading `ctx: &fyrqo::Ctx`
/// is the request's. `Err(fyrqo::error(404, "No such item"))` and `Err(fyrqo::redirect("/login", 303))` of a
/// `Result<T, fyrqo::Error>` are the answer. Any other `Err` is a 500, whose text is for the log.
#[proc_macro_attribute]
pub fn api(attr: TokenStream, item: TokenStream) -> TokenStream {
    use syn::parse::Parser;

    let parse = |input: syn::parse::ParseStream<'_>| -> syn::Result<Option<syn::LitInt>> {
        let method: syn::Ident = input.parse()?;
        if !matches!(method.to_string().as_str(), "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "OPTIONS") {
            return Err(syn::Error::new(method.span(), "expected GET, POST, PUT, PATCH, DELETE or OPTIONS"));
        }
        input.parse::<syn::Token![,]>()?;
        let path: syn::LitStr = input.parse()?;
        if !routes::is_route_path(&path.value()) {
            return Err(syn::Error::new(
                path.span(),
                "expected an absolute route path of static segments, [name] and (group), such as /items/[id]",
            ));
        }
        let mut status = None;
        if input.parse::<Option<syn::Token![,]>>()?.is_some() && !input.is_empty() {
            status = Some(success_status(input)?);
            input.parse::<Option<syn::Token![,]>>()?;
        }
        Ok(status)
    };
    let status = match parse.parse(attr) {
        Ok(status) => status,
        Err(e) => return e.to_compile_error().into(),
    };
    let f = parse_macro_input!(item as ItemFn);
    if !matches!(f.vis, syn::Visibility::Public(_)) || !f.sig.generics.params.is_empty() {
        return syn::Error::new_spanned(&f.sig, "a Fyrqo endpoint must be a public, non-generic function")
            .to_compile_error()
            .into();
    }
    if let Some(status) = status.filter(|s| matches!(s.base10_parse(), Ok(204u16)))
        && !gives_nothing(&f.sig.output)
    {
        let message = format!("an answer with the status {status} has no body: let the function give nothing, `()`");
        return syn::Error::new(status.span(), message).to_compile_error().into();
    }
    expand_export("api", f)
}

#[proc_macro_attribute]
pub fn export(_attr: TokenStream, item: TokenStream) -> TokenStream {
    expand_export("export", parse_macro_input!(item as ItemFn))
}

fn expand_export(mark: &str, f: ItemFn) -> TokenStream {
    let name = &f.sig.ident;
    let wrapper = format_ident!("{}{}", EXPORT_WRAPPER_PREFIX, name);
    let mut binds = Vec::new();
    let mut call_args = Vec::new();
    // A leading `ctx: &Ctx` is filled in here; the JSON arguments are the rest.
    let takes_ctx = f.sig.inputs.first().is_some_and(|a| matches!(a, FnArg::Typed(pt) if is_ctx(&pt.ty)));
    if takes_ctx {
        call_args.push(quote!(__ctx));
    }
    for (i, input) in f.sig.inputs.iter().enumerate().skip(usize::from(takes_ctx)) {
        let i = i - usize::from(takes_ctx);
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
            .map_err(|e| __text(::std::format!("{}: argument {}: {}", ::std::stringify!(#name), #i + 1, e)))?;
        });
        call_args.push(if by_ref { quote!(&#var) } else { quote!(#var) });
    }
    let called = if f.sig.asyncness.is_some() {
        quote!(#name(#(#call_args),*).await)
    } else {
        quote! {{
            static __QUICK: ::std::sync::atomic::AtomicU32 = ::std::sync::atomic::AtomicU32::new(0);
            ::fyrqo::bridge::call_plain(&__QUICK, || #name(#(#call_args),*))
        }}
    };
    let result = is_result(&f.sig.output);
    let missing = found::check(mark, name);
    let shared = quote!(#[doc(hidden)] #[allow(clippy::all, unused_mut, unused_variables)]);
    // `text`: what a text is as an error. `unwrap`: what an `Err` of the function is.
    let body = |text: proc_macro2::TokenStream, unwrap: proc_macro2::TokenStream| {
        let unwrap = result.then_some(unwrap);
        quote! {
            let __text = #text;
            #(#binds)*
            let __out = #called #unwrap;
            ::fyrqo::serde_json::to_value(&__out).map_err(|e| __text(e.to_string()))
        }
    };
    let own = format_ident!("{}{}", API_WRAPPER_PREFIX, name);
    // With the request it answers. An endpoint without either is always called as an export.
    let with_request = (mark == "api" && (takes_ctx || result)).then(|| {
        // `error()` and `redirect()` stay what they are. Any other error is its text, as in an export.
        let unwrap = quote! {
            .map_err(|e| {
                use ::fyrqo::endpoint::NotAnAnswer as _;
                match ::fyrqo::endpoint::Failed(e).answer() {
                    ::std::result::Result::Ok(error) => error,
                    ::std::result::Result::Err(e) => __text(e.to_string()),
                }
            })?
        };
        let body = body(quote!(::fyrqo::endpoint::text), unwrap);
        quote! {
            #shared
            pub fn #own<'a>(
                __ctx: &'a ::fyrqo::Ctx,
                __args: ::std::vec::Vec<::fyrqo::serde_json::Value>,
            ) -> ::fyrqo::BoxFuture<'a, ::std::result::Result<::fyrqo::serde_json::Value, ::fyrqo::Error>> {
                ::std::boxed::Box::pin(async move { #body })
            }
        }
    });
    let detached = takes_ctx.then(|| quote!(let __ctx = &::fyrqo::Ctx::detached();));
    let alone = if with_request.is_some() && takes_ctx {
        quote!(#own(__ctx, __args).await.map_err(|e| e.to_string()))
    } else {
        body(quote!(|text: ::std::string::String| text), quote!(.map_err(|e| e.to_string())?))
    };
    quote! {
        #missing
        #f
        #with_request

        #shared
        pub fn #wrapper(
            __args: ::std::vec::Vec<::fyrqo::serde_json::Value>,
        ) -> ::fyrqo::BoxFuture<'static, ::std::result::Result<::fyrqo::serde_json::Value, ::std::string::String>> {
            ::std::boxed::Box::pin(async move {
                #detached
                #alone
            })
        }
    }
    .into()
}

/// A `before` hook written in Rust (RFC 0019 §6), named in a `before` list from TS
/// (`import { auth } from 'rust:server'`, `export const before = [auth]`):
/// `#[fyrqo::before] pub async fn auth(ctx: Arc<fyrqo::Ctx>) -> fyrqo::Result<fyrqo::app::Before>`.
/// The Rust runtime calls it directly. For the TS runtime the macro adds the JSON wrapper the addon and the Wasm
/// build call, as for `#[fyrqo::export]`: the request's head, params, `locals` and `route.id` go in, `{ locals }` or
/// the answer comes out.
#[proc_macro_attribute]
pub fn before(attr: TokenStream, item: TokenStream) -> TokenStream {
    hook("before", attr, item)
}

/// An `after` hook written in Rust: `#[fyrqo::after] pub async fn stamp(ctx: Arc<fyrqo::Ctx>, response:
/// fyrqo::Response) -> fyrqo::Result<fyrqo::Response>`. On the TS runtime it gets the response's status and
/// headers, not its body; a response it returns with no body keeps the original's.
#[proc_macro_attribute]
pub fn after(attr: TokenStream, item: TokenStream) -> TokenStream {
    hook("after", attr, item)
}

fn hook(which: &str, attr: TokenStream, item: TokenStream) -> TokenStream {
    if !attr.is_empty() {
        return syn::Error::new(proc_macro2::Span::call_site(), format!("#[fyrqo::{which}] takes no arguments"))
            .to_compile_error()
            .into();
    }
    let f = parse_macro_input!(item as ItemFn);
    let arity = if which == "before" { 1 } else { 2 };
    if f.sig.asyncness.is_none() || !matches!(f.vis, syn::Visibility::Public(_)) || f.sig.inputs.len() != arity {
        let shape = if which == "before" {
            "pub async fn name(ctx: Arc<fyrqo::Ctx>) -> fyrqo::Result<fyrqo::app::Before>"
        } else {
            "pub async fn name(ctx: Arc<fyrqo::Ctx>, response: fyrqo::Response) -> fyrqo::Result<fyrqo::Response>"
        };
        return syn::Error::new_spanned(&f.sig, format!("#[fyrqo::{which}] needs `{shape}`")).to_compile_error().into();
    }
    let name = &f.sig.ident;
    let wrapper = format_ident!("{}{}", EXPORT_WRAPPER_PREFIX, name);
    let call = if which == "before" {
        quote! {
            let __out = #name(__ctx.clone()).await;
            ::fyrqo::hook_bridge::before_json(__out, &__ctx).await
        }
    } else {
        quote! {
            let __response = ::fyrqo::hook_bridge::response_from_json(__args.get(1).unwrap_or(&::fyrqo::serde_json::Value::Null));
            ::fyrqo::hook_bridge::after_json(#name(__ctx, __response).await).await
        }
    };
    let missing = found::check(which, name);
    quote! {
        #missing
        #f

        #[doc(hidden)]
        #[allow(clippy::all)]
        pub fn #wrapper(
            __args: ::std::vec::Vec<::fyrqo::serde_json::Value>,
        ) -> ::fyrqo::BoxFuture<'static, ::std::result::Result<::fyrqo::serde_json::Value, ::std::string::String>> {
            ::std::boxed::Box::pin(async move {
                let __ctx = ::std::sync::Arc::new(::fyrqo::hook_bridge::ctx_from_json(
                    __args.first().unwrap_or(&::fyrqo::serde_json::Value::Null),
                ));
                #call
            })
        }
    }
    .into()
}

/// A plugin's Rust half (RFC 0031): `#[fyrqo::plugin] pub fn tenant(options: TenantOptions) -> Tenant`, where
/// `Tenant: fyrqo::Plugin` and `TenantOptions: Deserialize` (or no parameter). Its TypeScript half names it
/// (`definePlugin({ rust: { plugin: 'my_crate::tenant', options } })`); the generated app calls the maker the macro
/// adds with those options, so the Rust server runs the plugin in the same place in the list.
#[proc_macro_attribute]
pub fn plugin(attr: TokenStream, item: TokenStream) -> TokenStream {
    if !attr.is_empty() {
        return syn::Error::new(proc_macro2::Span::call_site(), "#[fyrqo::plugin] takes no arguments")
            .to_compile_error()
            .into();
    }
    let f = parse_macro_input!(item as ItemFn);
    let shape = "pub fn name(options: Options) -> impl fyrqo::Plugin (the options are optional)";
    if f.sig.asyncness.is_some() || !matches!(f.vis, syn::Visibility::Public(_)) || f.sig.inputs.len() > 1 {
        return syn::Error::new_spanned(&f.sig, format!("#[fyrqo::plugin] needs `{shape}`")).to_compile_error().into();
    }
    let name = &f.sig.ident;
    // Named as an export's wrapper is: one function is either, so the names never meet.
    let maker = format_ident!("{}{}", EXPORT_WRAPPER_PREFIX, name);
    let make = if f.sig.inputs.is_empty() {
        quote! { let _ = __options; #name() }
    } else {
        quote! {
            #name(::fyrqo::serde_json::from_value(__options).map_err(|e| {
                ::std::format!("the options of plugin {}: {}", ::std::stringify!(#name), e)
            })?)
        }
    };
    let missing = found::check("plugin", name);
    quote! {
        #missing
        #f

        #[doc(hidden)]
        #[allow(clippy::all)]
        pub fn #maker(
            __options: ::fyrqo::serde_json::Value,
        ) -> ::std::result::Result<::std::sync::Arc<dyn ::fyrqo::Plugin>, ::std::string::String> {
            ::std::result::Result::Ok(::std::sync::Arc::new({ #make }))
        }
    }
    .into()
}

/// `fyrqo_worker::bindings!();`: includes `.fyrqo/rust/bindings.rs` (written by `fyrqo sync` from
/// the app's `wrangler.jsonc`), found by walking up from the crate being compiled.
#[proc_macro]
pub fn bindings(input: TokenStream) -> TokenStream {
    if !input.is_empty() {
        return syn::Error::new(proc_macro2::Span::call_site(), "bindings!() takes no arguments")
            .to_compile_error()
            .into();
    }
    match routes::generated("bindings.rs") {
        Some(path) => quote!(include!(#path);).into(),
        None => quote!(::std::compile_error!(
            "fyrqo_worker::bindings!: .fyrqo/rust/bindings.rs not found; run `fyrqo sync` (it is written from wrangler.jsonc)"
        );)
        .into(),
    }
}

fn worker_entry(attr: &str, item: TokenStream) -> TokenStream {
    let f = parse_macro_input!(item as ItemFn);
    if f.sig.asyncness.is_none() || !matches!(f.vis, syn::Visibility::Public(_)) {
        return syn::Error::new_spanned(f.sig.fn_token, format!("#[fyrqo::{attr}] needs a `pub async fn`"))
            .to_compile_error()
            .into();
    }
    let missing = found::check(attr, &f.sig.ident);
    quote!(#missing #f).into()
}

/// The Worker's Cron Trigger handler on the Rust runtime on Cloudflare (one per app):
/// `pub async fn nightly(event: worker::ScheduledEvent, env: worker::Env, ctx: worker::ScheduleContext)`.
/// A marker: the generated Worker crate calls it from `#[worker::event(scheduled)]`.
#[proc_macro_attribute]
pub fn scheduled(attr: TokenStream, item: TokenStream) -> TokenStream {
    if !attr.is_empty() {
        return syn::Error::new(proc_macro2::Span::call_site(), "#[fyrqo::scheduled] takes no arguments")
            .to_compile_error()
            .into();
    }
    worker_entry("scheduled", item)
}

/// A queue's consumer on the Rust runtime on Cloudflare: `#[fyrqo::queue("jobs")] pub async fn
/// jobs(batch: worker::MessageBatch<Job>, env: worker::Env, ctx: worker::Context) -> worker::Result<()>`.
/// A marker: the generated Worker crate dispatches on the batch's queue name.
#[proc_macro_attribute]
pub fn queue(attr: TokenStream, item: TokenStream) -> TokenStream {
    if syn::parse::<syn::LitStr>(attr).is_err() {
        return syn::Error::new(proc_macro2::Span::call_site(), "#[fyrqo::queue(\"name\")] needs the queue's name")
            .to_compile_error()
            .into();
    }
    worker_entry("queue", item)
}

/// A body codec of the app (RFC 0031 §6): `#[fyrqo::codec("application/x-ndjson")]` on a `pub struct` that
/// implements `fyrqo::codec::Codec` and `Default`. The build registers it on the Rust server and matches it, by this
/// type, with the codecs `src/hooks.ts` lists; at start the server checks the codec's `media_type()` is this type.
#[proc_macro_attribute]
pub fn codec(attr: TokenStream, item: TokenStream) -> TokenStream {
    if syn::parse::<syn::LitStr>(attr).is_err() {
        return syn::Error::new(
            proc_macro2::Span::call_site(),
            "#[fyrqo::codec(\"type\")] needs the media type it reads and writes",
        )
        .to_compile_error()
        .into();
    }
    let s = match syn::parse::<syn::ItemStruct>(item) {
        Ok(s) => s,
        Err(e) => return e.to_compile_error().into(),
    };
    let name = &s.ident;
    let missing = found::check("codec", name);
    // The registration the build writes needs both: say so here, at the type, rather than in generated code.
    quote! {
        #missing
        #s
        const _: () = {
            fn __fyrqo_codec<T: ::fyrqo::codec::Codec + ::core::default::Default>() {}
            let _ = __fyrqo_codec::<#name>;
        };
    }
    .into()
}

#[cfg(test)]
mod tests {
    use syn::parse::Parser;

    #[test]
    fn the_status_of_a_success_is_one_that_the_client_types_know() {
        let status = |text: &str| super::success_status.parse_str(text).map_err(|e| e.to_string());
        for good in ["status = 200", "status = 201", "status = 204"] {
            assert!(status(good).is_ok(), "{good}");
        }
        for bad in ["status = 199", "status = 205", "status = 404", "status = \"201\"", "code = 201", "status 201"] {
            assert!(status(bad).is_err(), "{bad}");
        }
        let nothing = |text: &str| super::gives_nothing(&syn::parse_str(text).unwrap());
        for unit in ["", "-> ()", "-> Result<(), String>", "-> fyrqo::Result<()>"] {
            assert!(nothing(unit), "{unit}");
        }
        for value in ["-> u8", "-> Result<u8, ()>", "-> Vec<()>", "-> Result"] {
            assert!(!nothing(value), "{value}");
        }
    }
}
