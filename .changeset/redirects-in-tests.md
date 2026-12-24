---
"fyrqo": patch
---

Changes (Requests): `testClient(app, { followRedirects: true })` follows a redirect as a browser does. After a 307 or a 308, such as the one for an address that ends in `/`, a `POST` went out as a `GET` without its body. After any redirect the headers of the call were gone, such as `authorization`.
