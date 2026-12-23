---
"fyrqo": minor
---

Changes (Hosts): server code on Cloudflare and Vercel is bundled for the host it runs on. Before, it was bundled for a browser,
with stand-ins for Node's modules: `createHash` from `node:crypto` built and then failed on every call.

- **Cloudflare**: Node's modules (`node:crypto`, `node:net`, `node:fs`…) are the ones Workers has, in your code, in the
  packages it uses and in `src/worker.ts`. Routes and packages can also import Cloudflare's own modules, such as
  `cloudflare:sockets`.
- **Vercel**: `assert`, `async_hooks`, `buffer`, `events` and `util` are the ones the Edge runtime has. `os`, `path`, `url`
  and the other small ones are still added to the function. An import of any other module stops the build, with the files
  that lead to it. The build warns about modules that are loaded with `import()` or a package's `require()`: they fail only
  when that code runs.
- **Packages** with an entry for the host (`workerd`, `edge-light` or `worker` in their `exports`) give that one. A package
  whose entry for servers needs no Node module gives it instead of the one for browsers.

**What to do when a build for Vercel stops now:** use the global `crypto.randomUUID()` in place of the one from `node:crypto`,
`crypto.subtle` for hashes, and web streams for `node:stream`. A page with `prerender` can still read files: load the
module where you use it, `await import('node:fs/promises')`.
