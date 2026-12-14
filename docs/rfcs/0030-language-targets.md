# RFC 0030: Language targets — one TypeScript app, compiled to the language you deploy

- Start date: 2026-12-14
- Author(s): axxra
- Status: draft
- Tracking issue:

## Summary

Fyrqo already compiles an app's portable TypeScript to native Rust (`fyrqo build --runtime rust`), and the
Rust build serves the same HTML byte for byte. This RFC makes that a general feature: **a language target**. TS and
Rust are the first two; Go is proposed as the third, and any language can follow by passing the same bar. Three
pieces make each new target cost mostly its compiler and not a second framework:

1. **One compiler, many emitters.** The compiler turns portable TS into a language-neutral intermediate form (the
   IR), and a small emitter per language writes that language from it. The Rust emitter moves onto the IR first,
   with no change to its output.
2. **A thinner runtime per language, generated where it can be.** What each language's runtime needs from Fyrqo
   (defaults, spec types, route tables, header rules, cache policy, validators, error pages) is generated from the
   one source the TS side uses, as `defaults.rs` and `spec.rs` are today. What is written by hand per language is
   only what must be: the HTTP server, async I/O and the render primitives.
3. **One conformance suite as the bar.** The fixtures that hold TS and Rust to the same bytes today become a
   language-neutral suite. A target is **supported** when it passes all of it; until then it is **experimental**.

The work starts once the feature set is complete (see "Order"), except step 1, which keeps the compiler from
growing Rust-specific in the meantime.

## Motivation

Many frameworks render HTML from TypeScript. None lets a team write one TypeScript app and ship its server as
native Rust, Go or another language, with the same output proven in CI. That is what Fyrqo can offer that others
can't: the language a team deploys becomes a build option, not a rewrite. Teams that must run Go or Rust in
production (platform rules, performance, existing services) can still write their web app in TypeScript, and teams
that start on TS can move their server to a compiled language later without touching their code.

The Rust target proves the model works. Today it is built as a one-off: the compiler emits Rust directly
(`packages/fyrqo/src/compiler/rust`, about 4,000 lines), and the runtime it targets is hand-written (`crates/fyrqo`
and `crates/fyrqo-server`, about 17,400 lines). Done the same way, every further language would cost that again.
The three pieces above bring that cost down to an emitter plus a smaller runtime, held to one suite.

If we do nothing, Fyrqo stays a two-runtime framework, and a later third target means reworking the compiler while
it is larger than it is now.

## Detailed design

### The IR

The portable subset of TS (`docs/guide/rust-backend.md`, "Portable TS") is already defined by what the
Rust emitter accepts. The IR is that subset made explicit:

- the app: routes with their params, layouts, pages, endpoints, hooks, guards, loaders, actions, error pages and
  render options;
- typed functions: statements and expressions of the portable subset, with every type resolved (numbers keep the
  distinction between integers and floats the Rust emitter already infers);
- render trees: elements, text, attributes, control flow (`Show`, `For`, `Suspense`) and island boundaries, so
  every target writes the same bytes;
- calls into the platform: `ctx.*` (request, cookies, session, kv, db, fetch, env, jobs), each a named operation the
  target's runtime implements.

The IR is internal at first (no public API), versioned, and serialisable to JSON so an emitter can be written and
tested outside the compiler.

The compiler's checks (what is not portable, and why) move to the IR builder, so every target reports the same
errors with the same positions.

### An emitter per language

An emitter takes the IR and writes a project in its language: the app's code, and the glue that registers routes
with that language's runtime. Each emitter declares what it supports (see "Capabilities"). The Rust emitter is the
first one rebuilt on the IR; `bun run e2e:rust` and the parity scripts must give the same bytes before and after.

### The runtime per language

Each target has a runtime library in its language (`crates/fyrqo` for Rust; for Go, a Go module). Its contract is:

- **generated:** defaults (`defaults.ts`), spec types (`spec/defs`), route matching tables, header and CORS rules,
  cache and revalidation policy, JSON Schema validators, the built-in error pages;
- **hand-written:** the HTTP server (HTTP/1.1, HTTP/2, HTTP/3 and TLS where the language has them), async I/O,
  streaming, the render primitives (escaping, attributes, stream boundaries), and the platform operations of
  `ctx.*`.

The generators already exist for defaults and spec types; this RFC extends them per language and adds the rest
of the generated list, so the hand-written core of every runtime, Rust's included, gets smaller.

### Conformance

Today `scripts/rust-parity.ts`, `scripts/http-parity.test.ts`, the shared fixtures in `crates/fyrqo/tests/fixtures`
and the conformance job (Bun, Node, Deno, Rust) hold the runtimes together. They become one suite:

- each case is data: an app (from `examples/` or a fixture), a request, and the exact response (status, headers
  that matter, body bytes);
- a target is run as a server on a port, and the suite sends the requests over HTTP, so it is the same for every
  language;
- CI runs the suite for every target. **Supported:** passes 100%; a behaviour change lands in every supported target
  in the same pull request, as it does for TS and Rust today. **Experimental:** its failures are listed and do not
  block; it becomes supported once it passes everything.

### Capabilities

Not every language has every piece (an HTTP/3 stack, a Workers host, a Tauri binding). Each target declares what it
supports. Building an app for a target that lacks something the app uses stops the build and names each route and
feature, because output that silently behaves differently is not acceptable. The route lists (`backend.routes`,
RFC 0028) let a project serve the rest from that target and those routes from another.

### A build is its routes and its runtime

What a build is gets chosen when it is built or deployed, not fixed in the app, so the same project can go out as
one server, or as several builds that each serve part of it (a Cloudflare Worker in TS for some routes, a server in
Rust or Go for others), without a change to its files. A build serves whatever its routes answer: HTML, JSON, a
stream, or a response it fetched from elsewhere. Fyrqo puts nothing between builds; how they reach each other (an
endpoint that forwards with `fetch`, a gateway, DNS) is the project's design. The typed client is typed from the
whole project, so it is the same for every build.

Two choices make a build:

- **Routes:** `--include` / `--exclude` (or `FYRQO_ROUTES`, or `routes` in the config), as today.
- **Runtime:** where the server runs, `--runtime <name>` (or `FYRQO_RUNTIME`). One option, one flat list; the
  language follows from the runtime, so there is no second option and no pair that can't be built:

  | Group | `runtime` | Language |
  | --- | --- | --- |
  | Server | `bun`, `node`, `deno` | TS |
  | Edge | `cloudflare`, `vercel`, `netlify`, `deno-deploy` | TS |
  | Edge | `cloudflare-rust` | Rust, compiled to Wasm |
  | Serverless | `aws-lambda`, `aws-lambda-rust`, later `aws-lambda-go` | as named |
  | Native server | `rust`, later `go`, … | the language it is named after |
  | Desktop and mobile | `tauri` | Rust |
  | Files only | `static` | none at run time |

  A platform that runs several languages has one name per language (`cloudflare`, `cloudflare-rust`). Each new
  language adds its native server and the platform names it supports. Without a runtime given, `bun`.

`fyrqo dev` runs TS, as today, and checks the server code against **every supported language**, so a project finds
out what isn't portable while writing it, not at deploy time. `portable: false` means "TS only": the checks are off,
and a build for a runtime in another language lists what it can't compile.

A runtime's own settings (a Worker's entry, a Vercel region, the Rust crate's folder) are passed with it, as a name
or as that runtime's function: `runtime: 'cloudflare'` or `runtime: cloudflare({ worker: 'cf/entry.ts' })`. The
functions are today's adapter functions under the new name; the `fyrqo/adapters/<name>` imports keep working.

Both ways of choosing are supported, and they combine:

- **By name, from the config.** A project that deploys several builds can name them once, so a deploy can't get
  their routes or runtime wrong:

  ```ts
  // fyrqo.config.ts
  export default defineConfig({
    builds: {
      edge: { runtime: cloudflare(), routes: { include: ['/api/edge', '/ws'] } },
      account: { runtime: 'rust', routes: { include: ['/api/account'] } },
    },
  })
  ```

  `fyrqo build edge` (or `FYRQO_BUILD=edge`) builds that one; `fyrqo build --all` builds each into
  `dist/<name>/`.
- **By arguments.** `fyrqo build --runtime cloudflare --include /api/edge --include /ws` needs no config at all.
- **Both.** Arguments given with a name override that build's settings for that run (`fyrqo build account
  --runtime go`).
- **Neither.** The config's top-level `runtime` and `routes` are the build made when no name and no argument is
  given.

`fyrqo routes` shows, for each route, the named builds that serve it, so a route no build serves, or one two builds
serve, is visible at a glance. It reports; it doesn't stop a build.

### What a runtime sets up, and what a build writes

Two kinds of files, kept apart:

- **Set up once, owned by the project.** Files the project edits and commits: a Worker's `wrangler.jsonc`, the
  Rust crate for the project's own Rust code (`server/`, `backend.crate`), later a Go module. `fyrqo add <runtime>`
  writes them and installs that runtime's dev dependencies (`fyrqo add cloudflare` already does this for
  Cloudflare; `fyrqo add rust` creates the crate, as `crate:<name>` does on first use today). `bun create fyrqo`
  and `fyrqo init` ask which runtimes the project deploys to and run the same setup for each. A file that exists
  is never overwritten. A build for a runtime that isn't set up stops with the `fyrqo add` command to run, as a
  missing feature package does today.
- **Written by every build, never edited.** Everything a runtime runs: the bundle or the compiled binary, the
  generated crate or module, the platform's output format (`.vercel/output`, a Netlify functions folder, a Worker
  entry). It goes under `dist/` (`dist/<name>/` for a named build), and a build replaces it.

So the project only holds what it chose to edit, and switching or adding a runtime is one `fyrqo add` and one build.

### Dependencies across languages

npm packages can't be compiled to another language; the portable subset already excludes them from server code.
Today Rust crates are the cross-language dependency (`#[fyrqo::export]`: a napi-rs addon on Bun, Node and Deno,
Wasm on edge hosts, linked natively in the Rust build). For more targets:

- **WebAssembly components** (WASI 0.2 and later) become the shared format: a library built once as a component is
  callable from every target's runtime. This is the standard the industry is converging on, so it doesn't tie
  Fyrqo to one language.
- A target may also link a native module where it is faster (a Rust crate in the Rust build; cgo in Go). This is an
  optimisation, never the only path.

### Order

1. **Now:** rebuild the Rust emitter on the IR, with no output change. This keeps the compiler language-neutral
   while the remaining features are built.
2. **After the feature set is complete:** the conformance suite as data, and the generated runtime parts for Rust.
3. **Go**, the first new target: a large server ecosystem, fast builds, single-binary deploys, and the HTTP/2,
   HTTP/3 and TLS pieces a runtime needs. Experimental first, supported when it passes the suite.
4. **Further languages** by demand, Goose among them once its ecosystem has HTTP, TLS and async I/O.

## Cost

- **Client:** none. Targets change the server only; the browser gets the same HTML and the same islands.
- **Performance:** none for existing apps. Each target is measured by the throughput and memory benchmarks Rust has
  today.
- **Maintenance:** the real cost. Every supported target is one more place a behaviour change lands. It is kept down
  by generating every part of a runtime that can be generated, by one conformance suite for all, and by the
  experimental tier, which may lag. Estimate per target: an emitter of 2,000–4,000 lines and a hand-written runtime
  core well below Rust's 17,400 once the generated parts exist.
- **CI time:** each target adds a build and a suite run; path filters keep it to changes that can affect a target.
- **Teaching:** "portable TS" already exists; a target adds only its name and its capability list.

## Alternatives

- **Embed a JS engine in each language.** Rejected earlier for Rust (latency, a third-party runtime in the path);
  the same holds for every target.
- **Compile everything to WebAssembly and run it in each language.** One target to maintain, but the output isn't
  native: no idiomatic code to read, slower calls into the host, and every host needs a Wasm runtime.
- **A separate hand-written framework per language.** The cost this RFC exists to avoid, and the output would drift.
- **Stay with TS and Rust.** Cheapest, and gives up what would make Fyrqo different.

## Adoption

`adapter` and `backend.runtime` become one option, `runtime`. Old configs keep working until 1.0, with a warning
that shows the new line: `adapter: cloudflareAdapter()` with `backend.runtime: 'rust'` is read as
`runtime: 'cloudflare-rust'`, and `adapter: bunAdapter()` as `runtime: 'bun'`. On the command line, `--runtime ts`
and `--runtime rust` keep today's meaning (the language, on the configured platform) for a config that still uses
`adapter`, with the same warning. `backend.routes` is read as `routes`. `builds` and `FYRQO_BUILD` are new and
optional. The IR is internal until an emitter outside this repository needs it, which would take its own RFC.

## Unresolved questions

- Which language after Go? Candidates by demand: Kotlin/Java (JVM shops), C#, Zig, Goose.

Decided (2026-12-14):

- A build is its routes and its runtime. One option, `runtime`, names where the server runs, and the language
  follows from it; a platform that runs several languages has one name per language. Chosen by arguments, by a
  named build in the config (`builds`), or both, with arguments overriding (see "A build is its routes and its
  runtime").
- The IR stays internal until two languages (Rust and Go) are built on it; then its JSON form is published, so
  others can write emitters in their own repositories.
