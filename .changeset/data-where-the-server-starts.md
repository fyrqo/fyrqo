---
"fyrqo": patch
---

Changes (Servers): a relative `path` of a SQLite store, and the folder of `data.files`, start in the folder the server is started in, on both runtimes. Before, the build wrote the folder of the build machine into its output: a server built in one container stage and started in the next could not open its database, and a copied `dist` worked on the data of the folder it was built in. `fyrqo dev`, `fyrqo preview`, `fyrqo start` and `loadApp()` in your tests still use the app's folder.

**What to do:** if a service manager starts your server in another folder than the app's, set its working directory to the app's folder, or write absolute paths in `data`. Nothing changes when you start it from the app's folder.
