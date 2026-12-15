---
'fyrqo': minor
---

Body codecs (RFC 0031 §6): `export const codecs = [{ type, decode, encode }]` in `src/hooks.ts` adds body types to
the built-in JSON, form data, `text/*` and bytes. A request body of a codec's type is decoded before `route()`
validates it (a decode error is a 400 that says why), and an endpoint that returns data instead of a `Response` is
answered in the type `Accept` asks for (q values and `*/*`, JSON first; a 406 when none fits). With codecs, a body of
a type no one reads is a 415 where the route declares a body. `codecConformance` in `fyrqo/test/drivers` checks a
codec. On the Rust server, a `#[fyrqo::codec("type")]` type implementing `fyrqo::codec::Codec` is the codec's Rust
half, registered by `fyrqo build` (or `AppBuilder::codec`); a TS codec without one runs on the TS runtime only and
the build warns. Apps without `codecs` are unchanged.

With the other server features, on both runtimes: decoding comes after the 308, 429, 401, CSRF 403 and 413, so a
caller with no credential gets the 401 whatever its body; `bodyLimit` counts the bytes received and no codec reads
past it; plugins run before the decode and their `after` sees the encoded answer; with `app.etag` the tag is over the
encoded body; an endpoint picked by `Api-Version` uses the codecs; the OpenAPI document and the reference page list
the codecs' types beside JSON (`openapiDocument` takes them as a fourth argument).

The response cache keeps one copy of a cached endpoint per type `Accept` picks (each with `Vary: Accept`), so a
client never gets a copy in a type it did not ask for; apps without codecs keep their keys. On the Rust runtime a
`route()`'s own `after` hooks see the encoded answer, as on TS.
