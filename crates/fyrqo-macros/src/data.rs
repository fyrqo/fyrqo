//! `#[derive(fyrqo::Data)]`: implements `fyrqo::Data` (TS type and JSON Schema) from the item and
//! its serde attributes. The TS text must equal what the CLI's fast scanner writes from the
//! source (`packages/fyrqo/src/cli/crates.ts`); `crates/fyrqo/tests/fixtures/data.rs` checks both.

use proc_macro2::TokenStream;
use quote::quote;
use syn::meta::ParseNestedMeta;
use syn::{Attribute, Data, DeriveInput, Fields, LitStr, Token, Type};

/// The serde attributes that change the JSON form.
#[derive(Default)]
struct Serde {
    rename: Option<String>,
    rename_all: Option<String>,
    rename_all_fields: Option<String>,
    tag: Option<String>,
    content: Option<String>,
    untagged: bool,
    transparent: bool,
    /// `skip` / `skip_serializing`: not in the JSON.
    skip: bool,
    /// `default` / `skip_serializing_if`: may be missing.
    optional: bool,
    flatten: bool,
}

/// `= "x"`, or `(serialize = "x", …)`: the serialized name.
fn str_value(meta: &ParseNestedMeta) -> syn::Result<Option<String>> {
    if meta.input.peek(Token![=]) {
        return Ok(Some(meta.value()?.parse::<LitStr>()?.value()));
    }
    let mut out = None;
    meta.parse_nested_meta(|m| {
        if m.path.is_ident("serialize") {
            out = Some(m.value()?.parse::<LitStr>()?.value());
        } else {
            skip_value(&m)?;
        }
        Ok(())
    })?;
    Ok(out)
}

fn skip_value(meta: &ParseNestedMeta) -> syn::Result<()> {
    if meta.input.peek(Token![=]) {
        meta.value()?.parse::<syn::Expr>()?;
    } else if meta.input.peek(syn::token::Paren) {
        meta.input.parse::<proc_macro2::Group>()?;
    }
    Ok(())
}

fn serde(attrs: &[Attribute]) -> syn::Result<Serde> {
    let mut s = Serde::default();
    for attr in attrs.iter().filter(|a| a.path().is_ident("serde")) {
        attr.parse_nested_meta(|meta| {
            let p = &meta.path;
            if p.is_ident("rename") {
                s.rename = str_value(&meta)?;
            } else if p.is_ident("rename_all") {
                s.rename_all = str_value(&meta)?;
            } else if p.is_ident("rename_all_fields") {
                s.rename_all_fields = str_value(&meta)?;
            } else if p.is_ident("tag") {
                s.tag = str_value(&meta)?;
            } else if p.is_ident("content") {
                s.content = str_value(&meta)?;
            } else if p.is_ident("untagged") {
                s.untagged = true;
            } else if p.is_ident("transparent") {
                s.transparent = true;
            } else if p.is_ident("skip") || p.is_ident("skip_serializing") {
                s.skip = true;
            } else if p.is_ident("default") || p.is_ident("skip_serializing_if") {
                s.optional = true;
                skip_value(&meta)?;
            } else if p.is_ident("flatten") {
                s.flatten = true;
            } else {
                skip_value(&meta)?;
            }
            Ok(())
        })?;
    }
    Ok(s)
}

/// serde's `rename_all` for a variant name (PascalCase in Rust).
fn rename_variant(name: &str, rule: &str) -> String {
    let snake = || {
        let mut out = String::new();
        for (i, c) in name.chars().enumerate() {
            if i > 0 && c.is_uppercase() {
                out.push('_');
            }
            out.push(c.to_ascii_lowercase());
        }
        out
    };
    match rule {
        "lowercase" => name.to_ascii_lowercase(),
        "UPPERCASE" => name.to_ascii_uppercase(),
        "camelCase" => name[..1].to_ascii_lowercase() + &name[1..],
        "snake_case" => snake(),
        "SCREAMING_SNAKE_CASE" => snake().to_ascii_uppercase(),
        "kebab-case" => snake().replace('_', "-"),
        "SCREAMING-KEBAB-CASE" => snake().to_ascii_uppercase().replace('_', "-"),
        _ => name.to_string(),
    }
}

/// serde's `rename_all` for a field name (snake_case in Rust).
fn rename_field(name: &str, rule: &str) -> String {
    let pascal = || {
        let mut out = String::new();
        let mut up = true;
        for c in name.chars() {
            if c == '_' {
                up = true;
            } else if up {
                out.push(c.to_ascii_uppercase());
                up = false;
            } else {
                out.push(c);
            }
        }
        out
    };
    match rule {
        "UPPERCASE" | "SCREAMING_SNAKE_CASE" => name.to_ascii_uppercase(),
        "PascalCase" => pascal(),
        "camelCase" => {
            let p = pascal();
            p[..1].to_ascii_lowercase() + &p[1..]
        }
        "kebab-case" => name.replace('_', "-"),
        "SCREAMING-KEBAB-CASE" => name.to_ascii_uppercase().replace('_', "-"),
        _ => name.to_string(),
    }
}

fn is_option(ty: &Type) -> bool {
    matches!(ty, Type::Path(p) if p.qself.is_none() && p.path.segments.last().is_some_and(|s| s.ident == "Option"))
}

/// Code for the TS text and the JSON Schema of named fields, as one object (with `tag` first,
/// for internally tagged variants), intersected with flattened fields.
fn object(
    fields: &syn::FieldsNamed,
    rule: Option<&str>,
    all_default: bool,
    tag: Option<(&str, &str)>,
) -> syn::Result<(TokenStream, TokenStream)> {
    let mut ts = Vec::new();
    let mut schema = Vec::new();
    let mut flat_ts = Vec::new();
    let mut flat_schema = Vec::new();
    if let Some((tag, value)) = tag {
        ts.push(quote! { parts.push(::std::format!("{}: {}", ::fyrqo::types::key(#tag), ::fyrqo::serde_json::Value::from(#value))); });
        schema.push(quote! {
            props.insert(#tag.to_string(), ::fyrqo::serde_json::json!({ "const": #value }));
            required.push(#tag);
        });
    }
    for f in &fields.named {
        let s = serde(&f.attrs)?;
        if s.skip {
            continue;
        }
        let ty = &f.ty;
        if s.flatten {
            flat_ts.push(quote! { <#ty as ::fyrqo::Data>::ts_ref() });
            flat_schema.push(quote! { <#ty as ::fyrqo::Data>::schema() });
            continue;
        }
        let ident = f.ident.as_ref().map(|i| i.to_string()).unwrap_or_default();
        let raw = ident.strip_prefix("r#").unwrap_or(&ident);
        let name = s.rename.unwrap_or_else(|| rule.map_or(raw.to_string(), |r| rename_field(raw, r)));
        let optional = is_option(ty) || s.optional || all_default;
        let q = if optional { "?" } else { "" };
        ts.push(quote! {
            parts.push(::std::format!("{}{}: {}", ::fyrqo::types::key(#name), #q, <#ty as ::fyrqo::Data>::ts_ref()));
        });
        schema.push(quote! { props.insert(#name.to_string(), <#ty as ::fyrqo::Data>::schema()); });
        if !optional {
            schema.push(quote! { required.push(#name); });
        }
    }
    let ts = quote! {{
        let mut parts: ::std::vec::Vec<::std::string::String> = ::std::vec::Vec::new();
        #(#ts)*
        let mut all: ::std::vec::Vec<::std::string::String> = ::std::vec::Vec::new();
        let flat: ::std::vec::Vec<::std::string::String> = ::std::vec![#(#flat_ts),*];
        if !parts.is_empty() || flat.is_empty() {
            all.push(if parts.is_empty() {
                "Record<string, never>".to_string()
            } else {
                ::std::format!("{{ {} }}", parts.join("; "))
            });
        }
        all.extend(flat);
        all.join(" & ")
    }};
    let schema = quote! {{
        let mut props = ::fyrqo::serde_json::Map::new();
        let mut required: ::std::vec::Vec<&str> = ::std::vec::Vec::new();
        #(#schema)*
        let mut s = ::fyrqo::serde_json::json!({ "type": "object", "properties": props });
        if !required.is_empty() {
            s["required"] = ::fyrqo::serde_json::json!(required);
        }
        let flat: ::std::vec::Vec<::fyrqo::serde_json::Value> = ::std::vec![#(#flat_schema),*];
        if flat.is_empty() {
            s
        } else {
            let mut all = ::std::vec![s];
            all.extend(flat);
            ::fyrqo::serde_json::json!({ "allOf": all })
        }
    }};
    Ok((ts, schema))
}

/// A tuple's TS and schema: `[A, B]`, or the inner type for one field.
fn tuple(fields: &syn::FieldsUnnamed) -> (TokenStream, TokenStream) {
    let tys: Vec<&Type> = fields.unnamed.iter().map(|f| &f.ty).collect();
    if let [ty] = tys.as_slice() {
        return (quote! { <#ty as ::fyrqo::Data>::ts_ref() }, quote! { <#ty as ::fyrqo::Data>::schema() });
    }
    let n = tys.len();
    (
        quote! { ::std::format!("[{}]", [#(<#tys as ::fyrqo::Data>::ts_ref()),*].join(", ")) },
        quote! { ::fyrqo::serde_json::json!({ "type": "array", "prefixItems": [#(<#tys as ::fyrqo::Data>::schema()),*], "minItems": #n, "maxItems": #n }) },
    )
}

pub fn expand(item: &DeriveInput) -> syn::Result<TokenStream> {
    if !item.generics.params.is_empty() {
        return Err(syn::Error::new_spanned(
            &item.generics,
            "#[derive(fyrqo::Data)] does not support generic types yet",
        ));
    }
    let name = &item.ident;
    let attrs = serde(&item.attrs)?;
    let (ts, schema) = match &item.data {
        Data::Struct(s) => match &s.fields {
            Fields::Named(f) if attrs.transparent => {
                let field = f.named.iter().find(|x| serde(&x.attrs).map(|s| !s.skip).unwrap_or(true));
                let ty = field.map(|x| &x.ty);
                (quote! { <#ty as ::fyrqo::Data>::ts_ref() }, quote! { <#ty as ::fyrqo::Data>::schema() })
            }
            Fields::Named(f) => object(f, attrs.rename_all.as_deref(), attrs.optional, None)?,
            Fields::Unnamed(f) => tuple(f),
            Fields::Unit => (quote! { "null".to_string() }, quote! { ::fyrqo::serde_json::json!({ "type": "null" }) }),
        },
        Data::Enum(e) => {
            let mut ts = Vec::new();
            let mut schema = Vec::new();
            for v in &e.variants {
                let vs = serde(&v.attrs)?;
                if vs.skip {
                    continue;
                }
                let raw = v.ident.to_string();
                let vname = vs
                    .rename
                    .unwrap_or_else(|| attrs.rename_all.as_deref().map_or(raw.clone(), |r| rename_variant(&raw, r)));
                let rule = vs.rename_all.as_deref().or(attrs.rename_all_fields.as_deref());
                let tagged = attrs.tag.as_deref().filter(|_| !attrs.untagged);
                let (t, s) = match (&v.fields, tagged, attrs.content.as_deref(), attrs.untagged) {
                    // Untagged: the content alone.
                    (Fields::Unit, _, _, true) => {
                        (quote! { "null".to_string() }, quote! { ::fyrqo::serde_json::json!({ "type": "null" }) })
                    }
                    (Fields::Named(f), _, _, true) => object(f, rule, false, None)?,
                    (Fields::Unnamed(f), _, _, true) => tuple(f),
                    // Internally tagged: the tag inside the object.
                    (Fields::Unit, Some(tag), None, _) => (
                        quote! { ::std::format!("{{ {}: {} }}", ::fyrqo::types::key(#tag), ::fyrqo::serde_json::Value::from(#vname)) },
                        quote! { ::fyrqo::serde_json::json!({ "type": "object", "properties": { #tag: { "const": #vname } }, "required": [#tag] }) },
                    ),
                    (Fields::Named(f), Some(tag), None, _) => object(f, rule, false, Some((tag, &vname)))?,
                    (Fields::Unnamed(f), Some(tag), None, _) if f.unnamed.len() == 1 => {
                        let (it, is) = tuple(f);
                        (
                            quote! { ::std::format!("{{ {}: {} }} & {}", ::fyrqo::types::key(#tag), ::fyrqo::serde_json::Value::from(#vname), #it) },
                            quote! { ::fyrqo::serde_json::json!({ "allOf": [{ "type": "object", "properties": { #tag: { "const": #vname } }, "required": [#tag] }, (#is)] }) },
                        )
                    }
                    (Fields::Unnamed(_), Some(_), None, _) => {
                        return Err(syn::Error::new_spanned(
                            v,
                            "internally tagged enums cannot have tuple variants (serde)",
                        ));
                    }
                    // Adjacently tagged: `{ tag: "V", content: … }`.
                    (fields, Some(tag), Some(content), _) => {
                        let inner = match fields {
                            Fields::Unit => None,
                            Fields::Named(f) => Some(object(f, rule, false, None)?),
                            Fields::Unnamed(f) => Some(tuple(f)),
                        };
                        match inner {
                            None => (
                                quote! { ::std::format!("{{ {}: {} }}", ::fyrqo::types::key(#tag), ::fyrqo::serde_json::Value::from(#vname)) },
                                quote! { ::fyrqo::serde_json::json!({ "type": "object", "properties": { #tag: { "const": #vname } }, "required": [#tag] }) },
                            ),
                            Some((it, is)) => (
                                quote! { ::std::format!("{{ {}: {}; {}: {} }}", ::fyrqo::types::key(#tag), ::fyrqo::serde_json::Value::from(#vname), ::fyrqo::types::key(#content), #it) },
                                quote! { ::fyrqo::serde_json::json!({ "type": "object", "properties": { #tag: { "const": #vname }, #content: (#is) }, "required": [#tag, #content] }) },
                            ),
                        }
                    }
                    // Externally tagged (serde's default): `"V"` or `{ V: … }`.
                    (Fields::Unit, None, _, false) => (
                        quote! { ::fyrqo::serde_json::Value::from(#vname).to_string() },
                        quote! { ::fyrqo::serde_json::json!({ "const": #vname }) },
                    ),
                    (fields, None, _, false) => {
                        let (it, is) = match fields {
                            Fields::Named(f) => object(f, rule, false, None)?,
                            Fields::Unnamed(f) => tuple(f),
                            Fields::Unit => unreachable!(),
                        };
                        (
                            quote! { ::std::format!("{{ {}: {} }}", ::fyrqo::types::key(#vname), #it) },
                            quote! { ::fyrqo::serde_json::json!({ "type": "object", "properties": { #vname: (#is) }, "required": [#vname], "additionalProperties": false }) },
                        )
                    }
                };
                ts.push(t);
                schema.push(s);
            }
            (
                quote! {{
                    let all: ::std::vec::Vec<::std::string::String> = ::std::vec![#(#ts),*];
                    if all.is_empty() { "never".to_string() } else { all.join(" | ") }
                }},
                quote! { ::fyrqo::serde_json::json!({ "anyOf": [#((#schema)),*] }) },
            )
        }
        Data::Union(u) => {
            return Err(syn::Error::new_spanned(u.union_token, "#[derive(fyrqo::Data)] does not support unions"));
        }
    };
    let ts_name = name.to_string();
    Ok(quote! {
        impl ::fyrqo::Data for #name {
            fn ts_ref() -> ::std::string::String {
                #ts_name.to_string()
            }
            fn ts() -> ::std::string::String {
                #ts
            }
            fn schema() -> ::fyrqo::serde_json::Value {
                #schema
            }
        }
    })
}
