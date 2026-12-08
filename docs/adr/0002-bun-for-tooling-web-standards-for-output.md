# ADR 0002: Bun for tooling, web standards for output

- Status: accepted
- Date: 2026-12-08

## Context

We want the fastest possible dev loop, a single tool for bundling, testing and running TypeScript, and deployable output for every runtime and host.

## Decision

- The CLI, compiler plugin, test runner and package manager are **Bun** (≥ 1.2).
- Everything that ships to production (the server bundle and client chunks) is **web-standard**: `Request`/`Response`, `ReadableStream`, `URL`, ES modules. It has no Bun or Node APIs. Adapters add the small runtime-specific shim.
- Packages export TypeScript sources during 0.x. Before 1.0 we publish compiled `dist` output with declarations so Node-based tools can consume the libraries. A Vite/unplugin integration (phase 2) brings the compiler to Node-only toolchains.

## Consequences

- Contributors and app developers need Bun installed for development.
- CI must prove portability by executing the Cloudflare/Vercel/Netlify/Lambda handlers (see `e2e/adapters.test.ts`).
