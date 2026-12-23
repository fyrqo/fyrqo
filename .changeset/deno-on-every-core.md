---
"fyrqo": patch
---

Changes (Hosts): the server of the Deno adapter starts on machines with more than one core, and uses them all.

**What to do:** start it with `deno run -A --unstable-net dist/deno/server.js`, as the build now prints. Deno lets threads share a port only with that flag.

- Without the flag one thread serves, and the start says how to use the others. Before, Deno ended the server with exit code 70.
- The worker threads work now. Before, each of them failed and was started again every second. If you set `FYRQO_WORKERS=1` or `--workers 1` because of this, you can remove it. Each thread keeps its own memory, as each process does on Bun and Node: the start names what this concerns in your app.
