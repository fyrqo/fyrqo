# fyrqo-server

Runs a [Fyrqo](https://www.fyrqo.com) app, or any fetch-style handler, as a native server on
hyper and tokio: static files with ranges and ETags, brotli/gzip, body and time limits,
`Forwarded`/`X-Forwarded-*`, request ids, access logs, a health endpoint, WebSockets and
graceful shutdown. It has the same options, defaults and flags (`--port`, `--host`, `--include`)
as the TypeScript server `@fyrqo/serve`, and both pass one conformance suite.

```rust
fn main() -> std::process::ExitCode {
    let app = fyrqo::App::builder()/* … */.build().expect("app");
    fyrqo_server::exit_code(fyrqo_server::run(app, fyrqo_server::ServeOptions::default()))
}
```

`exit_code` says in one line why a server did not start (a port that is taken, a variable that is
missing), and ends with code 1.

`FetchService` mounts an app in tower or axum. `fyrqo build --runtime rust` generates the
`main` for you.

MSRV: 1.89. License: MIT.
