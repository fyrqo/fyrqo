---
"fyrqo": patch
---

On Node an answer made of a text or of `Response.json()` goes out without a stream being made for it, and the address of a request is read once. Both are what Node's own classes give, as a test compares over thousands of cases; a small endpoint takes less processor time.

<!-- docs: none, nothing to write or to configure differently -->
