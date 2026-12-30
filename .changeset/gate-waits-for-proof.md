---
"fyrqo": patch
---

Changes (Servers): a full server on Bun, Node or Deno, whose pages wait for data and then compute, no longer lets too many of them in at once. A moment in which all of them waited looked like an idle server. Beside sixty visitors of such a page, the slowest tenth of the health checks took more than a second, and now takes a tenth of one.
<!-- docs: none, the guide already says that health checks answer at once -->
