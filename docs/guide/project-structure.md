---
title: Project structure
description: Where routes, components, stores, styles and static files live in a Fyrqo app.
section: Getting started
order: 3
---

# Project structure

```bash
my-app/
├─ src/
│  ├─ routes/            # file-based routes (pages, layouts, endpoints)
│  │  ├─ +layout.tsx
│  │  ├─ +page.tsx
│  │  └─ +404.tsx
│  ├─ components/        # any .tsx; islands are detected automatically
│  ├─ stores/            # global stores (defineStore)
│  ├─ hooks.ts           # optional middleware: export const handle (runs for every request)
│  └─ app.css            # global stylesheet (inlined when small)
├─ public/               # copied as-is: favicon, robots.txt, images
├─ fyrqo.config.ts       # adapter, budgets, document defaults
└─ tsconfig.json         # "jsx": "preserve", "jsxImportSource": "fyrqo"
```

## Build output

```bash
dist/
├─ client/               # public files + /_fyrqo/* hashed bundles (cache forever)
├─ server/               # app.js, manifest.js, entry.js (web-standard handler)
└─ …                     # adapter output: index.js, static/, cloudflare/, node/ …
```

## Imports

| Import | For |
| --- | --- |
| `fyrqo` | Components and reactivity: `signal`, `computed`, `effect`, `For`, `Show`, `onMount`, types |
| `fyrqo/store` | Global state: `defineStore`, `useStore`, `persisted`, `searchParam`, `resource` |
| `fyrqo/server` | Loaders, actions and endpoints: `redirect`, `error`, `json` |
| `fyrqo/config` | `defineConfig` for `fyrqo.config.ts` |
