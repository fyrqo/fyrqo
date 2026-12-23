---
"fyrqo": patch
---

The build finds every function of your crate that has one of Fyrqo's attributes. Until now some of them were left out without a word, and the endpoint, the hook or the queue's consumer was missing from the app. These no longer hide a function:

- a quote as a character (`'"'`), a raw text that ends in a backslash (`r"C:\"`) or a comment in a comment, anywhere above it
- another attribute with brackets in it, such as `#[doc = "see [x]"]`, or `#[cfg_attr(not(test), …)]` around it
- a name you import: `use fyrqo::api;` and `#[api(GET, "/items")]`
- `unsafe`, `const` and `extern "C"` functions, a function called `r#type`, and an export that is not `pub`
- a module written inside a file, `mod items { … }`
- a name that JavaScript keeps for itself, such as `delete`
- a `Cargo.toml` with a list before the package's name, a `[lib] path`, and any pattern in the workspace's `members`

What needs a feature that is not one of the crate's `default` features is left out, as it is when the crate is compiled.

The fields of a struct are read to its end too, also when an attribute in it holds a `}` or a `]`, such as a pattern to check. The endpoint's contract lost fields there.

Changes (Rust): a build stops, with the file and the line, when one of these attributes stands on something it can't use. Examples are `#[fyrqo::codec("…")]` on a struct that is not `pub`, `#[fyrqo::before]` on a function that is not `pub async fn`, and any of them in the body of a `macro_rules!` macro. It also stops when cargo compiles one that the build could not find, in an `include!` file for example. Until now the app was built without it.

**What to do:** write the function as the message says, or remove the attribute.
