---
'fyrqo': patch
---

Rust runtime: routes are matched without regular expressions (14× faster per lookup, the same matches as the TS router, checked against it); session keys are derived once instead of per request; a schema's `pattern` is compiled once in both runtimes; and the `format` rules (`email`, `uri`, `uuid`, dates) and number parsing are one source for both runtimes, so an email with a non-ASCII space is now rejected by Rust as it was by TS. Dependencies updated to their current lines (RustCrypto AES-GCM 0.11, HKDF 0.13, SHA-2 0.11, rusqlite 0.44, syn 3), and gzip uses the zlib-rs backend.
