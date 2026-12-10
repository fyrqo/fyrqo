---
title: CLI
description: fyrqo dev, build and preview. Plus create-fyrqo to scaffold new apps.
section: Reference
order: 1
---

# CLI

```bash
fyrqo <command> [options]
```

| Command | |
| --- | --- |
| `fyrqo dev` | Dev server with live reload (WebSocket). Rebuilds on save; build errors show in the terminal and as a page in the browser |
| `fyrqo build` | Production build: server bundle, island chunks, CSS, size report and budgets, then the adapter |
| `fyrqo preview` | Serves the production build: the server bundle, or the Rust binary with `--runtime rust` |
| `fyrqo sync` | Writes generated types (`.fyrqo/types`: route ids and channels (`routes.d.ts`), CSS imports, `rust:` imports, the API client, and the adapter's `platform`, such as Cloudflare bindings from `wrangler.jsonc`; with a crate, `.fyrqo/rust/routes.rs`). `fyrqo dev` writes them too, and `fyrqo build` all but the adapter's |
| `fyrqo migrate typed-routes` | Rewrites `PageProps<T>`, `LayoutProps` and `RequestContext` in route files to their route ids (`PageProps<'/blog/[slug]'>`). Review the diff; the generic forms keep working |
| `fyrqo migrate one-package` | Moves an app from the `@fyrqo/*` packages to `fyrqo` alone (0.7): rewrites imports such as `@fyrqo/adapter-node` to `fyrqo/adapters/node` in code and tsconfig, removes `@fyrqo/*` from package.json and depends on `fyrqo`. Then run your install. An import with no public path now is reported, not changed |
| `fyrqo add <names>` | Adds npm packages, or crates with `crate:<name>`; suggests Rust equivalents for server packages in portable apps. `fyrqo add cloudflare` sets the app up for [Cloudflare](/docs/cloudflare); `fyrqo add og` installs what [link preview images](/docs/head-seo#link-preview-images) are drawn with |
| `fyrqo tauri init` | Scaffolds `src-tauri` ([Apps](/docs/apps)); `--identifier com.example.app` |

| Option | |
| --- | --- |
| `--runtime <ts\|rust>` | Build for this runtime (env `FYRQO_RUNTIME`; default `backend.runtime`) |
| `--mode <app\|api>` | Serve pages and API, or only the API (env `FYRQO_MODE`) |
| `--port <n>` | Port for `dev` and `preview`. Default 3977 for dev and 3978 for preview |
| `--strict-port` | Fail if the port is taken, instead of moving to the next free one |
| `--root <dir>` | Project root (default: current directory) |
| `--cf-env <name>` | Cloudflare: the Wrangler environment to build, sync or dev for (env `CLOUDFLARE_ENV`) |
| `-v`, `--version` | Prints the version |
| `-h`, `--help` | Prints usage |

## Ports

Fyrqo's dev server defaults to **3977** ("FYRQ" on a phone keypad), so it doesn't collide with the many tools that use 3000, 5173 or 8080. If the port is taken, Fyrqo uses the next free one and prints:

```bash
port 3977 is in use, using 3978
```

Production servers built by the Bun, Node and Deno adapters follow the hosting convention instead: they listen on `$PORT`, or 3000.

## create-fyrqo

```bash
bun create fyrqo my-app                       # Bun server
bun create fyrqo my-site --adapter static     # static site
bun create fyrqo my-app --adapter cloudflare  # Cloudflare Workers
bun create fyrqo my-api --backend rust        # compiled to Rust, with a server/ crate
```

The template contains a layout, a home page with a counter island, a stylesheet, a favicon, `fyrqo.config.ts`, a strict `tsconfig.json`, `.gitignore`, and an `AGENTS.md` (with a `CLAUDE.md` that imports it) that tells AI coding assistants how to write Fyrqo code for this app.
