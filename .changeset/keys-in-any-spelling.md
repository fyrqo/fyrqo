---
"fyrqo": patch
---

The build finds a private key in the browser's files however its line breaks are written: as line breaks, as `\n` in one line of `.env`, or as on Windows. For a variable that holds JSON, such as a service account, it also looks for each part with a name like `private_key`, `clientSecret` or `token`, unless the part is an address or nothing but words, such as `same-origin`.
