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
