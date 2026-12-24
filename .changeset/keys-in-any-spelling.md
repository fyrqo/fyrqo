---
"fyrqo": patch
---

Changes (Build): the check that stops a build with a secret in the browser's files finds more of them. It finds a private key however its line breaks are written: as line breaks, as `\n` in one line of `.env`, or as on Windows. For a variable that holds JSON, such as a service account, it also looks for each part with a name like `private_key`, `clientSecret` or `token`, unless the part is an address or nothing but words, such as `same-origin`.

**What to do:** if the build stops now, take the value out of the code for browsers. Replace the key too, when a version that you published had it.
