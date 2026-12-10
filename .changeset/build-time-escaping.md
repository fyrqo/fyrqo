---
"fyrqo": patch
---

Build-time fixes: the inline locale and preference scripts escape `<`, `>`, U+2028 and U+2029 in config text, so a
value cannot end the `<script>`; CSP hashes of `head` scripts end a script at `</script >` as browsers
do; reading `#[derive(Data)]` attributes and og card HTML can no longer take exponential time, and an attribute with
a `]` inside a string is read.
