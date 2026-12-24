# fyrqo-macros

`#[fyrqo::api]` publishes a typed JSON endpoint from the app's backend crate.
`fyrqo sync` reads its signature for the client, and both runtimes validate incoming values.
The layouts of the `src/routes` folder with its URL cover it. The path can name a route group,
`"/(app)/greeting"`, which is not in the URL.

```rust
#[fyrqo::api(GET, "/greeting/[name]")]
pub fn greeting(name: String) -> String {
    format!("Hello, {name}!")
}
```

A leading `ctx: &fyrqo::Ctx` is the request. `Err(fyrqo::error(404, "No such item"))` and
`Err(fyrqo::redirect("/login", 303))` are the answer, and `status = 201` after the path sets the
status of a success.

See [Rust-first endpoints](https://www.fyrqo.com/docs/rust-backend#rust-first-endpoints)
for the supported parameter and return types.

`#[fyrqo::export]` makes a Rust function callable from TypeScript in a
[Fyrqo](https://www.fyrqo.com) app, re-exported as `fyrqo::export`:

```rust
#[fyrqo::export]
pub fn slugify(title: &str) -> String { /* … */ }
```

```ts
import { slugify } from 'rust:my_server'
```

The function stays as written. The macro adds a JSON-in/JSON-out wrapper that the Node-API addon
(dev and the TS runtime), the Wasm build (edge) and compiled TS (the Rust runtime) all call.
Any `Deserialize` argument and `Serialize` result works, as do `async fn` and
`Result<T, E: Display>` (an `Err` becomes a thrown error).

License: MIT.
