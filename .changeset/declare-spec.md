---
'fyrqo': patch
---

`fyrqo` declares `@fyrqo/spec`, which its image pipeline imports. Installs that did not happen to pull it in through another package failed to typecheck (`Cannot find module '@fyrqo/spec'`).
