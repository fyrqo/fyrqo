---
"fyrqo": patch
---

Changes (Build): a pattern in `publicAssets` that ends in a name means everything in the folder of that name. `exclude: ['internal']`, `['internal/']` and `['./internal/**']` all leave out the folder. Before, only `internal/**` did, and the other two published it without a word. `include: ['shared']` works the same way. The build warns about an `include` pattern that matches no file, and about a name in `exclude` that is not there.

**What to do:** if you had one of the shorter forms, deploy again, and take the files of that folder out of your host's and your CDN's caches.
