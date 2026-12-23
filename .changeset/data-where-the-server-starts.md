---
"fyrqo": patch
---

Changes (Servers): a relative `path` of a SQLite store, and the folder of `data.files`, start in the folder the server is started in, on both runtimes. Before, the build wrote the folder of the build machine into its output: a server built in one container stage and started in the next could not open its database, and a copied `dist` worked on the data of the folder it was built in. `fyrqo dev`, `fyrqo preview`, `fyrqo start` and `loadApp()` in your tests still use the app's folder. A server that begins a new, empty database or files folder says so in its log, with the whole path.

**What to do:** look at the folder your service manager or container starts the server in. When it is the app's folder, nothing changes. When it is another one, such as `dist` or `/`, the server would begin with a new, empty database there. Set the working directory to the app's folder, or write absolute paths in `data`, before you start the new version. `fyrqo build` stops when it finds such data in the folder it would replace.
