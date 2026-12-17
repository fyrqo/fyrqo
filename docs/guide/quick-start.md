---
title: Quick start
description: Create a Fyrqo app, run the dev server, build for production and deploy.
section: Getting started
order: 2
---

# Quick start

Fyrqo's tooling runs on [Bun](https://bun.sh) 1.4 or newer. The apps it builds run anywhere.

```bash
bun create fyrqo my-app
cd my-app
bun install
bun run dev
```

`bun create fyrqo` asks a few questions (TypeScript or Rust, where it deploys, which routes it serves); press Enter
for the defaults.

Open http://localhost:3977 (if that port is taken, the next free one; the terminal shows which). Edit `src/routes/+page.tsx`, and the page reloads as soon as you save.

## Choose the starter

Use `--kind app` for pages, `--kind api` for a server with a GET endpoint at `/api/hello`,
`--kind app-api` for both or `--kind static` for a static site. Omitting the option keeps
the original starter. The kind chooses the files. [Route lists](/docs/api-mode) choose what a deployment serves.
TypeScript supports `--adapter bun|node|deno|static|cloudflare|vercel|netlify|aws-lambda`.
Use `--backend rust` with the Rust, Cloudflare or static adapter.

In an existing directory, preview the files first. Run the second command to add missing files.
Existing files, including package manifests, stay untouched. Check dependencies and scripts in a retained manifest.

```bash
bunx fyrqo init --kind app-api --dry-run
bunx fyrqo init --kind app-api --yes
bun install
bunx fyrqo generate page 'articles/[slug]'
bunx fyrqo g server api/status
```

## Scripts

| Command | What it does |
| --- | --- |
| `bun run dev` | Dev server with live reload. Rebuilds in tens of milliseconds. |
| `bun run build` | Production build: hashed assets, size report, budgets, then the adapter. |
| `bun run preview` | Serves the production build locally. |

## Pick a deployment target

The scaffolder defaults to a self-contained Bun server. For a static site:

```bash
bun create fyrqo my-site --adapter static
```

For Cloudflare Workers, `--adapter cloudflare` ([Cloudflare](/docs/cloudflare)). Any other host is one line in `fyrqo.config.ts`: see [Deployment](/docs/deployment).

## Your first island

```tsx title="src/components/Counter.tsx"
import { signal } from 'fyrqo'

export function Counter() {
  const count = signal(0)
  return (
    <button type="button" onClick={() => count.value++}>
      Clicked {count.value} times
    </button>
  )
}
```

Use it from any page. Because it uses a signal and a click handler, the compiler turns it into an island. The page stays HTML, and about 2 KB of JavaScript (compressed) loads when the button scrolls into view.
