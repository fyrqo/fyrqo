# RFC 0015: Server-only code and public environment variables

- Start date: 2026-12-11
- Author(s): axxra
- Status: implemented (2026-12-11; accepted 2026-12-11, when the maintainer approved the plan that includes it)
- Tracking issue:

## Summary

Make the line between server and browser code something the build enforces, not something the app has to
remember:
- Modules can be marked server-only, and the browser build fails, naming the import chain, if island code
  reaches one.
- Environment variables are server-only unless they carry a public prefix. Public ones are inlined into browser
  code, typed, and checked at build time.

## Motivation

Today the build already removes a route module's server exports (`loader`, `action`, `head`…) and everything only
they use from the browser bundle, so a database client imported for a loader never ships. That covers the common
case, but not these:

- **An island, or a helper it uses, imports a server module directly.** Say `lib/db.ts`, or a config file with an
  API key. The bundler just includes it. The secret is in a public JavaScript file, or the build ships a client for
  a server SDK, and nothing warns.
- **Environment variables.** `process.env.X` in island code is `undefined` in the browser (`process` doesn't exist
  there), so the code fails at run time. There is no supported way to hand public config (an analytics ID, a public
  API URL) to the browser, so apps hard-code it or pass it as island props on every page.
- **A server variable that's missing** shows up as a failure at the first request that needs it, not at start.

Every mature framework has this line: SvelteKit `$lib/server` and `$env/static/public`, Next.js `server-only` and
`NEXT_PUBLIC_`, Astro and Vite `PUBLIC_`/`VITE_`. Fyrqo should too, in its own terms.

## Detailed design

### 1. Server-only modules

A module is server-only when any of these holds:
- its file name ends in `.server.ts` or `.server.tsx` (for example `src/lib/db.server.ts`);
- it lives under `src/server/`;
- it imports the marker `import 'fyrqo/server-only'` (for code outside `src/`, and for packages);
- it's one of Fyrqo's server entry points: `fyrqo/server`, `fyrqo/openapi` and the adapters.

**The check.** The browser build resolves each island's import graph after removing server exports. If it reaches
a server-only module, the build fails and prints the whole chain:

```
✖ src/lib/db.server.ts is server-only, but the browser build reaches it:
    src/routes/cart/Cart.tsx (island)
    → src/lib/cart.ts
    → src/lib/db.server.ts
  Load the data in the page's loader and pass what the island needs as props, or fetch it from an endpoint.
```

- A route file may still import server-only modules for its `loader`, `action` or `head`: those exports and their
  imports are removed before the check, as today.
- Node and Bun built-ins (`node:fs`, `bun:sqlite`) reached from island code fail the same way, with the chain.
  Only the prefixed names are checked: browser libraries import bare `path` or `events` and rely on the bundler's
  browser versions.
- A file that re-exports a server-only module reaches it, even when the island uses none of it.
- `export const search` in a route file is removed from the browser build like `loader` and `action`: its schema
  comes from `fyrqo/openapi`.
- The server build is unaffected. Islands render on the server too, so there is no "client-only" error.
  Browser-only code goes in `onMount`/effects, or in a page with `ssr = false`, as documented.

### 2. Environment variables

- **Server code** reads variables as it does today, through `ctx.platform.env` or the host's API. They never go
  into browser code.
- **Public variables** carry the prefix `FYRQO_PUBLIC_` (`env.publicPrefix` changes it; the default lives in
  `defaults.ts`). They're read as `import.meta.env.FYRQO_PUBLIC_API_URL` in any code; the browser build inlines
  their values at build time.
- In browser code, any other `import.meta.env.X` or `process.env.X` fails the build, naming the variable and the
  file. `import.meta.env.DEV` and `process.env.NODE_ENV` stay allowed, as now.
- **Declared and typed**, optionally:

  ```ts
  // fyrqo.config.ts
  env: {
    public: { FYRQO_PUBLIC_API_URL: { required: true }, FYRQO_PUBLIC_ANALYTICS_ID: {} },
    server: { DATABASE_URL: { required: true }, STRIPE_KEY: { required: true } },
  }
  ```

  - `fyrqo sync` writes the types, so `import.meta.env.FYRQO_PUBLIC_API_URL` is a `string` and a typo is a type
    error.
  - A required public variable that's missing fails the build.
  - A required server variable that's missing fails the server at start, with the list of what's missing, in both
    runtimes. Not at the first request.
- **Rust runtime:** public values are inlined at build time, so the HTML both runtimes send is identical. Server
  variables are checked at start by `fyrqo-server`, against the same declaration (a spec field).

### Secret scan

The import check can't see every route a secret might take (a value copied into a constant, or a JSON file imported
by an island). So after the browser build, Fyrqo searches its JavaScript and CSS for the values of the app's server
variables: those declared in `env.server`, and those named in the app's `.env` files. Only values set at build time
and 8 characters or longer are searched for (`env.scanMinLength`). A match fails the build, naming the variable and
the file, never printing the value. `env.scan: false` turns it off.

The scan doesn't search for every variable of the machine: a CI runner sets dozens that aren't secrets (`HOME`,
`GITHUB_SERVER_URL`), and their values appear in ordinary code. A secret that only CI sets is searched for once
it's declared in `env.server`.

### 3. What the browser receives, in one place

The docs get one page, "Server and browser code", that says exactly what reaches the browser:
- island code and its imports;
- island props, serialized into the HTML;
- the state of stores used during rendering;
- public environment variables;
- what endpoints return.

Nothing else. Props over `ISLAND_PROPS_WARN_BYTES` (default 16 KB, in `defaults.ts`) get a development warning: the
data is in every page's HTML.

## Cost

- Client runtime: 0 bytes (build-time checks and inlining).
- Build: one walk of each island's resolved graph, which the bundler has already resolved.
- Teaching: one rule ("`.server.ts`, `src/server/`, or `fyrqo/server-only`"), with error messages that say what to
  do.

## Alternatives

- **Rely on the server-export removal only** (today): it misses direct imports from islands, which is the leak
  that happens in practice.
- **A lint rule instead of a build error**: easy to ignore, and a leaked key can't be taken back once it's
  deployed.
- **Inline every `process.env` like some bundlers' `env: 'inline'`**: that is exactly how secrets leak.

## Adoption

- Apps whose islands import a server-only module today get a build error that explains the fix. That's the
  intended effect, and the changelog calls it out.
- `process.env.X` in browser code already fails at run time; it now fails at build time instead.
- Nothing else changes. Public variables are new.

## Implementation plan

1. Mark the server entry points. Add `fyrqo/server-only` (an empty module that only marks).
2. Client build: a resolve-time check in the island build, with the import chain. Tests: direct import, a
   transitive import, the marker, built-ins, and a route file whose loader import is removed (no error).
3. Env: the inlining of the public prefix, and the browser-build error for other names. Then `env` in the config
   schema, `fyrqo sync` types, the build-time required check, and the server start check in TS and Rust (spec
   field).
4. The development warning for island props size.
5. Docs: the "Server and browser code" page, `config.md` (generated), and the changeset.

## Decided

- **The folder** is `src/server/` by default, and `serverOnly.dirs` changes it.
- **The prefix** is `FYRQO_PUBLIC_` by default, and `env.publicPrefix` changes it.
- **Island props warning:** the size is `app.islands.propsWarn` (16 384 bytes; `0` for never), read by both
  runtimes.
