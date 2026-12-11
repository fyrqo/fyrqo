---
"fyrqo": patch
---

Security fixes, the same on the TS and Rust runtimes:

- **Compression cache:** only a shareable copy of a hashed asset is cached compressed: a `GET` answered `200` with an `ETag`, no `Set-Cookie`, and no `no-store` or `private`, keyed by path and `ETag`. Before, any response under `/_fyrqo/` was cached by path alone, so a `POST` to an asset's URL could make later visitors get the app's 404 page as that asset, and one visitor's page could be served to the next.
- **Channels over SSE:** a POSTed frame needs the session's token (`x-fyrqo-channel-token`), which only the client that opened the stream receives, in its `hello` frame; the public `conn.id` is no longer enough to send frames as another connection. POSTs are taken only for SSE sessions and only when `sse` is among `realtime.transports`. Rust session ids and tokens now come from a CSPRNG (the OS's, or `crypto.getRandomValues` on Workers).
- **Request URL on Node:** the URL is built from `Host` plus the request's path, so a target like `//evil.example/transfer` is a path on this site and no longer changes the origin the cross-site check compares against. An invalid `Host` gets `400` from the built-in server (Node, Bun) and the Rust server, where `Host` and `X-Forwarded-Host` can no longer change the path that is served.
- **Redirects:** the trailing-slash redirect's `Location` is a path (`/about?x=1`), no longer a full URL, and leading slashes collapse to one there and in the i18n redirect from the source locale's prefix, so `/en//evil.example` no longer redirects to `//evil.example`.
