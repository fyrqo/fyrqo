---
title: Runtimes
description: The same app on the TypeScript runtime or compiled to native Rust, as a full app or API only. Pick per build, switch with one flag.
section: Deploy
order: 2
---

# Runtimes

Fyrqo has two backends that never mix in one request path. Each serves pages and endpoints alike, every render mode, and whichever routes [`backend.routes`](/docs/api-mode) lists:

| Backend | Where it runs |
| --- | --- |
| **`runtime: 'ts'`** | Bun, Node, Deno, Cloudflare, Vercel, Netlify, Lambda |
| **`runtime: 'rust'`** | native binary, Cloudflare Rust Worker, inside a Tauri app |

Both runtimes serve the same HTML byte for byte (checked in CI), with the same options and defaults. The Rust runtime is experimental: some rare cases still behave differently, and a build stops at the code it can't compile ([how each host is tested](/docs/support#hosts)). An island whose HTML needs such code does not stop it: the build names the island, and the Rust server leaves [its HTML to the browser](/docs/rust-backend#islands).

- **You write TypeScript either way.** `fyrqo dev` always runs your TS on Bun, with instant reloads.
- **The build picks the runtime.** `fyrqo build --runtime rust` compiles pages, layouts, loaders, actions, endpoints, hooks and channels into one Rust crate. Nothing runs in a JS engine on the server; islands stay JavaScript in the browser.
- **The deploy can narrow the routes.** `--include /api` or `FYRQO_ROUTES_INCLUDE=/api` serves only the API from the same build ([Serving some routes](/docs/api-mode)).

```ts title="fyrqo.config.ts"
export default defineConfig({
  backend: { runtime: 'rust' },
})
```

## Choosing

| Pick | When |
| --- | --- |
| `ts` | You want npm packages on the server, or the widest choice of hosts |
| `rust` | You want lower latency and memory, one binary to ship, an offline desktop/mobile app, or a Rust codebase to grow into |

On the TypeScript runtime, `dev` and `build` allow TypeScript and npm packages by default. Set `portable: true` to validate server code during development before switching to Rust. Rust builds always check compatibility. Explicit `portable: false` prevents switching to Rust. See [Rust backend](/docs/rust-backend).

## Hosts

| Adapter | `ts` | `rust` |
| --- | --- | --- |
| `fyrqo/adapters/rust` (Docker, VPS, Fly…) | — | one native binary + Dockerfile |
| `fyrqo/adapters/cloudflare` | JS Worker | Rust Worker (Wasm) |
| `fyrqo/adapters/static` | yes | yes (pages rendered by the binary) |
| `fyrqo/tauri` | static pages | the whole app, in-process |
| Bun, Node, Deno, Vercel, Netlify, AWS Lambda | yes | — (a clear error) |

A package that needs Node's own modules runs on Bun, Node, Deno, Netlify and AWS Lambda. Cloudflare Workers has
[most of these modules](/docs/cloudflare#nodes-modules-and-npm-packages), Vercel's Edge runtime
[only a few](/docs/deployment#nodes-modules-on-vercel).

### Code that needs Bun

`fyrqo dev` and `fyrqo build` run on Bun, whatever the adapter is. The finished server runs on the adapter's host. So
`bun:sqlite` or `Bun.file` works while you develop, and fails on Node. The build tells you:

- An `import` of `bun` or `bun:…` in server code stops the build for every host but Bun, because the server could not
  start. The message names the files that lead to it.
- The global `Bun` in your own code, and `await import('bun:…')`, are a warning. Only that code fails, when a request
  runs it.

```
✖ Node does not have bun:sqlite, but the server code imports it:
    src/routes/report/+page.tsx → src/lib/db.ts → bun:sqlite
```

Use a module that the host has (`node:sqlite`, `node:fs/promises`), or ask first with `typeof Bun !== 'undefined'`. A
file that asks gets no warning. The build itself renders pages with `prerender`, so they can use `Bun`, and load its
modules where they need them: `await import('bun:sqlite')`. The server renders some of them too: a page with
`revalidate`, and one like `/posts/[slug]` for an address that is not in its `entries`. A
[static export](/docs/deployment#static) can use all of it.
