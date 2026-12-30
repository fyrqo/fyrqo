---
title: Contributing
description: How to build, test and propose changes to Fyrqo.
section: Project
order: 2
---

# Contributing

Fyrqo is MIT-licensed and developed in the open at [github.com/fyrqo/fyrqo](https://github.com/fyrqo/fyrqo).

```bash
git clone https://github.com/fyrqo/fyrqo
cd fyrqo
bun install
bun run test         # unit tests
bun run e2e          # real-browser tests (Chrome)
bun run typecheck
bun run typecheck:workers  # the runtime sources against the Cloudflare Workers types
bun run lint
bun run size         # runtime budgets
```

The docs are in the core repo under `docs/guide`. The website itself is [fyrqo/site](https://github.com/fyrqo/site): run it with `bun run dev` there, and `bun run link-core ../fyrqo` to see unreleased docs and changes.

## Rules of the codebase

- **Strict TypeScript**: no `any`, no non-null assertions, and no new casts in library code. A test counts every type escape, and the counts only go down.
- **Every package is tested**: the coverage gates are 83% of lines and 85% of functions, over all packages together. The goal is 90% of lines.
- For **bundle budgets** the runtime must stay under 6.7 KB brotli, the loader under 1.62 KB, the store under 5.9 KB and the client router under 9.4 KB. Run `bun run size` and explain any increase in the PR.
- **Web standards first**: `Request`/`Response`, Speculation Rules, View Transitions, `popover`, before custom code.
- **Conventional commits** and a changeset for every user-facing change.

## Proposing larger changes

Open an RFC in `docs/rfcs/` before writing code for new APIs or anything that changes what ships to the browser. Architecture decisions are recorded in `docs/adr/`.

Read the [code of conduct](https://github.com/fyrqo/fyrqo/blob/main/CODE_OF_CONDUCT.md) and the [security policy](https://github.com/fyrqo/fyrqo/blob/main/SECURITY.md) before participating.
