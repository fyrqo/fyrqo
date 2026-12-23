---
'fyrqo': patch
---

On the TypeScript runtime, an endpoint now answers only the methods it exports a handler for (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS`, and `HEAD` through `GET`). Every other method gets the 405, on every host, as on the Rust runtime.
