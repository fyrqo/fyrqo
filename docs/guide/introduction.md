---
title: Introduction
description: Fyrqo is a TypeScript web framework that ships HTML, not JavaScript. Pages are server-rendered, and only interactive components load code.
section: Getting started
order: 1
---

# Introduction

Fyrqo is a TypeScript web framework built around one idea: **the fastest JavaScript is the JavaScript you never send**.

Every page renders to HTML on the server. The compiler then looks at your components. If a component uses a `signal()`, an event handler or a store, it becomes an **island**: a small, independently loaded piece of the page. Everything else stays plain HTML. A page with no interactive components ships **0 KB** of JavaScript.

```tsx title="src/routes/+page.tsx"
import { Counter } from '../components/Counter.tsx'

export const head = { title: 'Hello' }

export default function Home() {
  return (
    <main>
      <h1>Static HTML, zero JS</h1>
      <Counter /> {/* the only part that loads code */}
    </main>
  )
}
```

## What you get

| Feature | What it means |
| --- | --- |
| **0 KB by default** | Static pages ship no JavaScript at all. |
| **Inferred islands** | No directives needed: the compiler finds the interactive components. |
| **{{size:runtime}} runtime** | Compiled fine-grained signals bound directly to the DOM. No virtual DOM. |
| **Global state** | Stores shared across islands, persisted to localStorage or IndexedDB, synced across tabs. |
| **Instant navigation** | Speculation Rules prerender the next page; View Transitions animate it. Or opt into client navigation with loading states. |
| **End-to-end types** | The browser calls your API with the types of its endpoints. No code generator, no types written twice. [See how](/docs/quick-start#end-to-end-types). |
| **Every rendering mode** | SSR, streaming, prerender, ISR, client-only pages and static sites, chosen per page. |
| **Runs anywhere** | The server is a web `Request → Response` handler. Adapters for Bun, Node, Deno, Cloudflare, Vercel, Netlify, AWS Lambda and static hosting. The same app can be a native server in [Rust or Duoryn](/docs/runtimes), a [desktop or mobile app](/docs/apps) and a [browser extension](/docs/extension). |
| **Budgets in CI** | Every build reports brotli sizes and fails when you go over budget. |

## How it compares

Most meta-frameworks hydrate the whole page: they ship the framework, a router and every component, then re-run them in the browser. Islands frameworks avoid that, but you mark islands by hand. Fyrqo combines:

- **islands inferred by the compiler** (nothing to forget, nothing shipped by accident),
- **compiled signals** (no re-rendering, tiny runtime),
- **an MPA with prerendering** (instant navigation without a client router).

> [!NOTE]
> Fyrqo is pre-1.0. The core is tested end to end in real browsers, but APIs may change in minor versions. Every change is listed in the changelog with migration notes.

## Next steps

- [Quick start](/docs/quick-start): create an app in one command.
- [Islands](/docs/islands): how the compiler decides what ships.
- [State management](/docs/state-management): global stores in two lines.
