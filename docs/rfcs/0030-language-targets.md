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

Not breaking. `runtime: 'ts' | 'rust'` gains values as targets arrive; existing projects don't change. The IR is
internal until an emitter outside this repository needs it, which would take its own RFC.

## Unresolved questions

- Is the option still called `runtime`, or does `target` say it better once there are more than two? (A rename
  keeps `runtime` as an alias.)
- Should the IR's JSON form be published early so the community can write emitters, or kept internal until two
  targets use it?
- Which language after Go? Candidates by demand: Kotlin/Java (JVM shops), C#, Zig, Goose.
