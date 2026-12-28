---
"fyrqo": patch
---

Changes (Servers): a server in Duoryn tells the length of an answer that comes from the app's JavaScript also where the answer is longer than 4 MiB, so a browser shows how far a download is. An answer to `HEAD` says the same length as the one to `GET`, and no memory is taken for it.

<!-- docs: none, a repair -->
