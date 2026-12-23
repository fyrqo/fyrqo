---
"fyrqo": patch
---

A build for a host without Bun names the code that needs it.

Changes (Build): an import of `bun` or `bun:…` in server code stops the build for every host but Bun, and the message names the files that lead to it. For Node, Deno, Netlify and AWS Lambda, the build ended well before, and the server stopped as it started.

**What to do:** use a module that the host has (`node:sqlite`), or `bunAdapter()`.

Changes (Build): the global `Bun` in your own server code, and `await import('bun:…')`, are a warning for these hosts. That code works in `fyrqo dev`, which runs on Bun, and fails on the host. See [Code that needs Bun](/docs/runtimes#code-that-needs-bun).
