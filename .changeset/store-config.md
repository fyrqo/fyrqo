---
'@fyrqo/store': patch
---

`@fyrqo/store` declares `@fyrqo/config`, which `preference()` imports for its defaults. Installs that did not pull it in through another package failed to typecheck.
