# fyrqo-macros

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
