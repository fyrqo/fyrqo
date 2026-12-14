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
