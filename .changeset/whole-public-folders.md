---
"fyrqo": patch
---

Changes (Build): a name in `publicAssets.exclude` leaves out everything in the folder of that name: `['internal']`, `['internal/']` and `['./internal/**']` are the same. Before, only `internal/**` left it out, and the shorter forms published the folder without a word. The build warns about a name in `exclude` that is not there.

**What to do:** if you had one of the shorter forms, deploy again, and take the files of that folder out of your host's and your CDN's caches.

Changes (Build): a name in `publicAssets.include` publishes everything in the folder of that name. Before, `['shared']` meant only a file called `shared`, so nothing of the folder was in the build. The build warns about an `include` pattern that matches no file.

**What to do:** look at the names in your `include` lists. Where one is a folder in `public/`, all of its files are published now: if you publish only some, name those instead.
