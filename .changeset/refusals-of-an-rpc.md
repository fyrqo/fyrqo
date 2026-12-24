---
"fyrqo": patch
---

Changes (API): `throw error(404, 'No such order')` in the handler of a [unary RPC](https://www.fyrqo.com/docs/grpc#refuse-a-call) reaches the caller as `not_found` with its message. 401, 403, 404, 409 and 429 have a code each, and another status below 500 is `invalid_argument`. The caller got `internal` (HTTP 500), and the error was reported as a failure of the server.

Changes (API): `call()` of a unary RPC works on Cloudflare Workers, where it threw `Invalid redirect value` before it sent anything. When the service refuses, it throws an `ApiError` with the service's `status`, `message` and `problem` (`{ code, message }`). It threw an `Error` that named the HTTP status alone.

Changes (Rust): a handler of `fyrqo::rpc` can answer `Err(Fault::Refused(404, message))`, with the same codes as in TypeScript. `Fault` holds a text now, so it is no longer `Copy`.

**What to do:** in Rust, clone a `Fault` that is used twice, and add `Refused` to a `match` that lists every fault.
