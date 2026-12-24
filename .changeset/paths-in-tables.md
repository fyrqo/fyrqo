---
"fyrqo": patch
---

Changes (Languages): the build warning about a hook that compares `url.pathname` also finds a table by address (`RULES[path]`, `rules.get(path)`), a `URLPattern` and `url.href.includes('/admin')`. In an app whose pages have several addresses, such a check sees only one of them.
