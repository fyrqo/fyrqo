# RFC 0004: Typed routes and end-to-end types

- Start date: 2026-12-09
- Author(s): axxra
- Status: accepted
- Tracking issue: —

## Summary

The route scanner already knows every route. This RFC writes what it knows into `.fyrqo/types/routes.d.ts`, so
that:

- a route is named by its pattern, the string people already see in the file tree and the docs: `'/blog/[slug]'`;
- `href('/blog/[slug]', { slug })` is checked by the compiler (unknown route, missing or extra param, wrong search
  params are type errors) and costs a few bytes at runtime;
- `PageProps<'/blog/[slug]'>`, `LayoutProps<'/blog'>` and `RequestContext<'/blog/[slug]'>` infer `data`, `form`,
  `params` and `search` from the route module's own exports, replacing the hand-written generics of
  `packages/router/src/types.ts:32-42` (`PageProps<ReturnType<typeof loader>>`);
- Rust gets the same route ids (a generated `routes.rs`) and `#[derive(fyrqo::Data)]` for exact TS types of Rust data;
- the typed API client (`fyrqo/client`) and realtime `connect()` reuse the same ids and the same generated file;
- `fyrqo dev` rewrites the file when a route file is added, removed or renamed, and only then.

## Motivation

From the code today:

- Page props are typed by hand, and every app repeats the same dance: `PageProps<ReturnType<typeof loader>>`
  (`examples/basic/src/routes/chart/+page.tsx:14`) or `PageProps<Awaited<ReturnType<typeof loader>>>`
  (`examples/rust-app/src/routes/greet/[name]/+page.tsx:11`). `params` is `Record<string, string>` unless typed by
  hand (`types.ts:5`, `:32-38`), `form` is `unknown` (`types.ts:36-37`), and layouts are `LayoutProps` with `data:
  unknown` (`examples/basic/src/routes/+layout.tsx:3`).
- Links are strings. A renamed folder breaks every `<a href="/blog/…">` silently; `buildPath`
  (`packages/router/src/match.ts:89-101`) exists but is internal and untyped.
- The typed API client keys operations by OpenAPI path (`/api/users/{id}`, `packages/openapi/src/client.ts:1-3`,
  `document.ts:67-69`), so the same endpoint has two names. Its types exist only when the OpenAPI document is
  enabled (`packages/cli/src/build.ts:213`, `:225-232`): endpoints that just `return json(user)` have no client
  types at all, because `json()` returns a plain `Response` (`packages/server/src/handler.ts:172`).
- Realtime connections are typed by repeating the contract: `connect<typeof contract>('chat')`
  (`packages/realtime/src/client.ts:1-3`, `:80`), and a typo in `'chat'` is a runtime 404.
- Rust data reaches TS through a regex over every `pub struct` with named fields (`packages/cli/src/crates.ts:155-170`);
  enums, tuple structs and anything the regex misses become `unknown` (`crates.ts:226`).

None of this needs new information: the scanner (`packages/router/src/scan.ts:49-133`), the channel list
(`build.ts:251-259`) and the crate scanner have it all. It just isn't written down for the type checker.

## Detailed design

### Route ids

A route's id is its **URL pattern** as the scanner computes it (`urlPattern`, `scan.ts:45-46`): `'/'`,
`'/blog/[slug]'`, `'/docs/[...path]'`, `'/[[lang]]/pricing'`. Route groups are not part of it (`(marketing)/about`
→ `'/about'`), which is right for links. The scanner's internal `id` (`scan.ts:111`, the folder path such as
`blog/[slug]`) stays internal.

Layouts and error boundaries belong to folders, and two groups can share a URL (`(marketing)/+layout.tsx` and
`(app)/+layout.tsx` are both at `/`). So **layout ids keep groups**: `'/'`, `'/(marketing)'`, `'/blog'`.

### The generated file

`.fyrqo/types/routes.d.ts` (already in every app's `include`, `packages/create-fyrqo/template/tsconfig.json`):

```ts
// Written by fyrqo from src/routes and src/channels. Do not edit.
export {}
type M<T> = T // keeps hover text short

declare module '@fyrqo/router' {
  interface Routes {
    '/': {
      params: {}
      page: M<typeof import('../../src/routes/+page.tsx')>
      layouts: ['/']
    }
    '/blog/[slug]': {
      params: { slug: string }
      page: M<typeof import('../../src/routes/blog/[slug]/+page.tsx')>
      layouts: ['/', '/blog']
    }
    '/docs/[...path]': { params: { path: string }; page: …; layouts: ['/'] }      // '' when absent (match.ts:79-80)
    '/[[lang]]/pricing': { params: { lang?: string }; page: …; layouts: ['/'] }   // left out when absent
    '/api/users/[id]': {
      params: { id: string }
      endpoint: M<typeof import('../../src/routes/api/users/[id]/+server.ts')>
    }
  }
  interface Layouts {
    '/': M<typeof import('../../src/routes/+layout.tsx')>
    '/blog': M<typeof import('../../src/routes/blog/+layout.tsx')>
  }
}

declare module '@fyrqo/realtime' {
  interface Channels {
    chat: M<typeof import('../../src/channels/chat.ts')>
  }
}
```

The params types follow the matcher exactly: required for `[x]`, `string` (possibly `''`) for `[...x]`, optional for
`[[x]]` (`match.ts:24-44`, `:76-81`), and nothing for a segment that only *contains* brackets (`/files/[name].txt`
is a static segment to the matcher, `match.ts:27`, and in the shared fixtures, `scripts/gen-route-fixtures.ts:24`).
The generator calls `compilePattern` instead of re-parsing, so it cannot disagree with it.

`typeof import()` keeps the file independent of module contents: editing a loader does not rewrite
`routes.d.ts`, the TS server re-infers by itself. This is the shape SvelteKit's generated `$types` uses
(`typeof import('./+page.server.js').load`), and the circularity it creates (the page's default export reads a type
that reads the same module's `loader`) is fine as long as the loader's inferred type does not depend on the component,
which it never does.

### Public API (`@fyrqo/router`, re-exported from `fyrqo` and `fyrqo/navigation`)

```ts
/** Filled in by `.fyrqo/types/routes.d.ts`. */
export interface Routes {}
export interface Layouts {}
export type RouteId = keyof Routes & string
export type PageId = { [K in RouteId]: Routes[K] extends { page: unknown } ? K : never }[RouteId]
export type RouteParams<R extends RouteId> = Routes[R]['params']
export type SearchParams<R extends RouteId> = /* from the page/endpoint module's `search` export, else {} */

/** Loader and action data of a route module. */
type LoaderData<Mod> = Mod extends { loader: (...a: never[]) => infer T } ? Awaited<T> : undefined
type ActionData<Mod> = Mod extends { action: (...a: never[]) => infer T } ? Exclude<Awaited<T>, Response> : never
```

**Pages and layouts.** `PageProps` and `LayoutProps` accept a route id:

```tsx
// src/routes/blog/[slug]/+page.tsx
import type { PageProps, RequestContext } from 'fyrqo'

export const loader = async (ctx: RequestContext<'/blog/[slug]'>) => {
  const post = await ctx.db.query<Post>('select * from posts where slug = ?', [ctx.params.slug]) // slug: string
  return { post: post[0] }
}

export default function Post(props: PageProps<'/blog/[slug]'>) {
  props.data.post   // Post | undefined, from loader
  props.params.slug // string
  props.form        // the action's result (minus Response), or undefined
  props.search      // typed when the module exports `search` (below)
}
```

```ts
// packages/router/src/types.ts (sketch)
export type PageProps<R = unknown, P extends Params = Params> =
  R extends `/${string}`
    ? R extends RouteId ? RoutePageProps<R> : UnknownRoute<R>
    : LegacyPageProps<R, P> // today's PageProps<D, P>, deprecated
```

The dispatch is on "a string literal starting with `/`": no real loader returns a type like that, so the old
`PageProps<Data>` form keeps working. A literal that is not a route (a typo, a deleted folder, or `routes.d.ts` not
written yet) resolves to an `UnknownRoute<'/blgo'>` type whose `data` is `never`, so the error points at the literal
instead of silently being `unknown`.

Layout data: each layout receives its **own** loader's data (`handler.ts:590-610` runs every layout's loader and passes
`results[i]` to layout `i`), so `LayoutProps<'/blog'>['data']` is `LoaderData<Layouts['/blog']>`.

**Endpoints, loaders, hooks.** `RequestContext<'/api/users/[id]'>` types `params` and `search`;
`EndpointHandler<'/api/users/[id]'>` likewise. The old `RequestContext<P extends Params>` form keeps working through
the same dispatch.

**Search params.** A page or endpoint may export a `search` schema with the existing schema builder:

```ts
import { s } from 'fyrqo/openapi'
export const search = s.object({ page: s.number().int().min(1).default(1), q: s.string().optional() })
```

`ctx.search` (new on `RequestContext`) is the parsed, typed value; `props.search` the same on the page. The schema
is the one `route()` already uses for `query` (`packages/openapi/src/route.ts:19-47`) and that the Rust runtime
already validates from `operations.json` (`build.ts:216-217`), so both runtimes parse it identically. What happens
when the URL does not match the schema is option `routes.invalidSearch` (below). A module without `search` has
`ctx.search: {}` and `ctx.url.searchParams` as today.

**Links: `href`.**

```ts
import { href } from 'fyrqo/navigation'

href('/blog/[slug]', { slug: 'hello world' })              // '/blog/hello%20world'
href('/docs/[...path]', { path: 'a/b' })                    // '/docs/a/b'
href('/[[lang]]/pricing', {})                               // '/pricing'
href('/blog', {}, { search: { page: 2 }, hash: 'top' })     // '/blog?page=2#top'
href('/about')                                              // '/about'; a params argument is a type error
href('/blgo')                                               // type error: not a route
```

```ts
export function href<R extends PageId | EndpointId>(route: R, ...args: HrefArgs<R>): string
// HrefArgs: [] or [params?] when the route has no required params, else [params]; then [options?: { search?, hash? }]
```

At runtime `href` is `buildPath` (`match.ts:89-101`) plus `URLSearchParams` for `search`: about 300 bytes, and only
in islands that import it (`navigate()` takes its result, `packages/dom/src/navigation.ts:105`). It is portable TS:
the Rust compiler maps it to `fyrqo::router::build_path` (`crates/fyrqo/src/router.rs:149`) plus a new
`fyrqo::router::search_string`, both covered by the shared route fixtures. A compiler pass inlines calls whose
arguments are all literals (`href('/about')` → `'/about'`), so most static links cost nothing.

**Mismatch check.** A `PageProps<'/x'>`, `LayoutProps<'/x'>` or `RequestContext<'/x'>` literal inside a route file
that is not that file's own id is a build error with a code frame (cheap: the ssr compile already walks the module,
`packages/compiler/src/transform.ts`). It catches the copy-pasted page that silently types against its neighbour.

### Typed API client: one name per endpoint

`createClient()` (`packages/openapi/src/client.ts`) accepts route ids as well as OpenAPI paths:

```ts
const api = createClient()
await api.get('/api/users/[id]', { params: { id } })   // new: the route id
await api.get('/api/users/{id}', { params: { id } })   // still works: the OpenAPI path
```

`routes.d.ts` adds an `Endpoints` interface derived from the `+server.ts` module types, so the client is typed
**without** the OpenAPI document:

- with `route({ … })` (`route.ts:19-47`): params, query, body and response from the schemas, as `apiDts` does today
  (`packages/openapi/src/types.ts:49-82`);
- with a plain handler: params from the route id, `search` from the module's `search` export, and the response from
  the handler's return type. For that, `json()` becomes generic and branded, with no runtime change:
  `json<T>(data: T, init?): TypedResponse<T>` where `interface TypedResponse<T> extends Response { readonly __data?: T }`.
  A handler that returns a bare `Response` is `unknown`.

When the OpenAPI document is on, its schema-derived types win for paths both describe. `api.d.ts` keeps being
written for people who consume the OpenAPI types directly.

### Realtime: channels by name

`connect('chat')` infers the contract from `Channels['chat']['contract']`
(`packages/realtime/src/channel.ts:13-44`); an unknown name is a type error. `connect<typeof contract>(name)` keeps
working for channels on other servers (separate frontends, `ConnectOptions.baseUrl`, `client.ts:32-35`). Channel
ids are file names (`build.ts:251-259`), served at `CHANNEL_PREFIX + name`; nothing new at runtime.

### Rust

**`#[derive(fyrqo::Data)]`** (in `crates/fyrqo-macros`, re-exported by `fyrqo`):

```rust
#[derive(serde::Serialize, serde::Deserialize, fyrqo::Data)]
#[serde(rename_all = "camelCase")]
pub struct Post { pub slug: String, pub title: String, pub published_at: Option<String>, pub tags: Vec<Tag> }

#[derive(serde::Serialize, fyrqo::Data)]
#[serde(tag = "kind")]
pub enum Block { Text { body: String }, Image { src: String, alt: String } }
```

The derive implements `fyrqo::Data` (`fn ts() -> &'static str` and `fn schema() -> serde_json::Value`, the JSON
Schema, computed by the macro from the item and its serde attributes: `rename`, `rename_all`, `tag`, `content`,
`untagged`, `skip`, `default`, `flatten`), so the TS type comes from the compiler's view of the type, not from a regex.
The CLI reads it two ways:

- **Fast path** (`fyrqo sync`, dev): the crate scanner (`crates.ts:107-172`) recognises `#[derive(… Data …)]` items
  and generates interfaces and unions (enums today become `unknown`, `crates.ts:226`). The plain "every `pub
  struct`" fallback stays for one minor, with a deprecation note in `rust.d.ts`.
- **Exact path** (`fyrqo build --runtime rust`): the generated crate's build prints each `Data` type's `ts()` into
  `.fyrqo/rust/types.json`, and the build fails if it differs from the fast path, so the regex scanner can never
  silently drift from the macro.

`#[fyrqo::export]` functions that return `Data` types type their `rust:` import exactly (`rust.d.ts`,
`crates.ts:229-257`), so a TS loader that returns `await getPost(slug)` gets `PageProps<'/blog/[slug]'>['data']` from
Rust, end to end.

**Route ids in Rust.** `fyrqo sync` writes `.fyrqo/rust/routes.rs`, included with `fyrqo::routes!()` (the same
include mechanism RFC 0003 uses for `bindings.rs`):

```rust
// Generated by fyrqo from src/routes. Do not edit.
pub struct BlogSlug;
impl fyrqo::Route for BlogSlug {
    const ID: &'static str = "/blog/[slug]";
    type Params = BlogSlugParams;
}
#[derive(Debug, Clone, serde::Deserialize)]
pub struct BlogSlugParams { pub slug: String }
impl BlogSlug {
    /// `/blog/[slug]` with its params filled in.
    pub fn href(slug: &str) -> String { /* fyrqo::router::build_path */ }
}
```

`AppBuilder` gains typed variants of `loader`/`action`/`api` (`crates/fyrqo/src/app.rs:298-346`, which take a
`&str` pattern today):

```rust
App::builder().page_loader::<routes::BlogSlug, _, _, _>(|ctx, params: routes::BlogSlugParams| async move {
    Ok(load_post(&params.slug).await?)   // -> Post: fyrqo::Data
})
```

A misspelled route is a compile error (no such type), params are a struct, and the returned type must be `Data`. When
a Rust loader serves a TSX page (allowed today through `AppBuilder::loader`, `app.rs:318-329`), the CLI records the
pair from an attribute it can scan, `#[fyrqo::loader(routes::BlogSlug)]`, and `routes.d.ts` types that page's `data`
from the Rust return type instead of from the TS module.

### Dev and sync

- `build()` already scans routes first (`build.ts:124-125`) and writes `assets.d.ts` (`build.ts:266`).
  `writeRouteTypes(root, scan, channels)` runs right after the scan, before bundling, so a build that fails later
  still updates types. `fyrqo sync` calls it too (no bundling: the scan is a glob).
- The file is compared before it is written, like `assets.d.ts` (`packages/cli/src/app-types.ts:16`), so the TS
  server only re-checks when the route list changed.
- `fyrqo dev` watches `srcDir` recursively (`packages/cli/src/dev.ts:175-181`); adding, removing or renaming a
  `+page`/`+layout`/`+server` file or a channel triggers the rebuild that rewrites the file. Editing a file never
  rewrites it (contents are reached through `typeof import`).
- `bun run typecheck` already runs `fyrqo sync` for the examples first (AGENTS.md), so CI type-checks against fresh
  route types.

### Config options

New `routes` section in `packages/cli/src/schema.ts`; defaults in `packages/config/src/defaults.ts`:

| Option | Default constant | Value | Meaning |
| --- | --- | --- | --- |
| `routes.types` | `ROUTE_TYPES` | `true` | write `routes.d.ts` (and `routes.rs` when there is a crate) |
| `routes.checkIds` | `ROUTE_ID_CHECK` | `'error'` | `PageProps<'…'>` naming another route: `'error'`, `'warn'` or `false` |
| `routes.invalidSearch` | `INVALID_SEARCH` | `'defaults'` | a URL that fails the `search` schema: `'defaults'` (drop the bad keys, apply defaults) or `'400'` (problem response, like `route()`) |
| — | `TYPES_DIR` | `'.fyrqo/types'` | replaces the literal in `app-types.ts:14` and `build.ts:231` |

`routes.invalidSearch` goes into `AppOptions` (`packages/spec/defs/index.ts`) so the Rust runtime reads it.

## Cost

- **Client size:** `href` ≈ 300 B brotli, only where imported; literal calls are inlined to strings. Report with
  `bun run size` in the PR that adds it. Nothing else reaches the browser (types only).
- **Server:** parsing `search` per request when a module exports it (the same validator `route()` runs).
- **Type-check time:** one `typeof import()` per route module; negligible next to checking the modules themselves.
- **Teaching:** one idea (a route is named by its pattern) replaces three (`ReturnType` generics, OpenAPI paths,
  channel generics).

## Alternatives

- **Per-route generated `$types` modules** (`import type { PageProps } from './$types'`, SvelteKit's model). No route
  string to repeat, but it needs a `rootDirs` tsconfig trick or files written next to sources, and it doesn't help
  `href`, which needs the global list anyway. The single file covers both.
- **Route ids as folder paths** (`blog/[slug]`, the scanner's internal id). Matches the file tree, but groups leak
  into links and two names exist for one URL. Patterns are what users type in links.
- **Type-level parsing of the pattern** (template literal types computing params from `'/blog/[slug]'`). Works
  without generation for params, but still needs the list of valid routes, and deep template types slow the checker
  and give poor errors. Generated objects are simple and fast.
- **Codegen of a full `routes.ts` runtime object** (`routes.blog.slug({ slug })`). Nice autocomplete, but adds a
  module every island imports, and renames move every call site's shape, not only a string.
- **Inferring Rust types from rustdoc JSON** instead of a derive. Exact, but needs nightly and a full compile; the
  derive gives the exact type on stable, and the fast scanner covers dev.

## Adoption

Not breaking. `PageProps<Data>`, `LayoutProps<Data>` and `RequestContext<Params>` keep working, for shared
components outside `src/routes` (resolved question 4). A codemod (`fyrqo migrate typed-routes`, new
`packages/cli/src/migrate.ts`) rewrites `PageProps<ReturnType<typeof loader>>` and
`PageProps<Awaited<ReturnType<typeof loader>>>` in a route file to `PageProps<'<its id>'>`. The starter and examples
switch at once. The struct-regex fallback for `rust.d.ts` stays one minor.

## Implementation plan

- [x] **1. Generator.** New `packages/router/src/typegen.ts` (`routeTypes(scan, channels, root): string`, using
  `compilePattern`), `writeRouteTypes` in `packages/cli/src/app-types.ts`, called from `packages/cli/src/build.ts`
  (after `scanRoutes`) and the `sync` branch of `packages/cli/src/cli.ts:68-77`; `TYPES_DIR` and `ROUTE_TYPES` in
  `packages/config/src/defaults.ts`. Tests: `packages/router/test/typegen.test.ts` (snapshot for the patterns of
  `scripts/gen-route-fixtures.ts:15-30`, groups, optional/rest params, `/files/[name].txt`, endpoints-only routes),
  `packages/cli/test/app-types.test.ts` (no rewrite when unchanged).
- [x] **2. Types.** `Routes`, `Layouts`, `RouteId`, `PageId`, dispatching `PageProps`/`LayoutProps`/
  `RequestContext`/`EndpointHandler` in `packages/router/src/types.ts`, exports in `packages/router/src/index.ts`
  and `packages/cli/src/index.ts`. Tests: type tests `packages/router/test/types.test-d.ts` run by
  `bun run typecheck` (data/form/params inference, legacy form still compiles, unknown id fails with `never`), plus
  `examples/basic` and `examples/rust-app` migrated (`chart/+page.tsx`, `greet/[name]/+page.tsx`).
- [x] **3. `search`.** `ctx.search` in `packages/router/src/types.ts`, parsing in `packages/server/src/handler.ts`
  (pages, endpoints, `props.search`), `INVALID_SEARCH` default and `AppOptions.invalidSearch` in
  `packages/spec/defs/index.ts` (regenerate), `operations.json` entries for page `search` schemas in
  `packages/cli/src/build.ts`; Rust parsing in `crates/fyrqo/src/app.rs` and `ctx.rs`. Tests:
  `packages/server/test/handler.test.ts` (defaults vs 400), Rust parity through `scripts/rust-parity.ts` with a
  `search` page added to `examples/basic`.
- [x] **4. `href`.** `packages/router/src/match.ts` (`searchString`), `href` in `packages/dom/src/navigation.ts`
  (re-exported by `fyrqo/navigation`), literal inlining in `packages/compiler/src/transform.ts`, Rust mapping in
  `packages/compiler/src/rust/emit.ts` and `fyrqo::router::search_string` in `crates/fyrqo/src/router.rs`. Tests:
  `scripts/gen-route-fixtures.ts` gains search cases (checked by `scripts/route-fixtures.test.ts` and
  `crates/fyrqo/tests/router.rs`), `packages/compiler/test/compiler.test.ts` (inlined literal), size report.
- [x] **5. ID check.** Literal check in `packages/compiler/src/transform.ts` with the route id passed from
  `packages/compiler/src/plugin.ts`; `ROUTE_ID_CHECK`. Tests: `packages/compiler/test/compiler.test.ts` (error with
  code frame; off when `false`).
- [x] **6. API client.** `Endpoints` in the generator, `TypedResponse` and generic `json` in
  `packages/server/src/handler.ts`, route-id keys in `packages/openapi/src/client.ts` (mapping with `openapiPath`,
  `document.ts:67`). Tests: `packages/openapi/test` type tests (route-id and OpenAPI keys, plain handler response
  inferred, schema types win), runtime test that both key forms hit the same URL.
- [x] **7. Channels.** `Channels` interface and `connect` overloads in `packages/realtime/src/client.ts`. Tests:
  `packages/realtime/test` type test; unknown name fails.
- [x] **8. `#[derive(fyrqo::Data)]`.** `crates/fyrqo-macros/src/lib.rs` (derive: `ts()`, `schema()` from serde
  attributes), `fyrqo::Data` trait in `crates/fyrqo/src/lib.rs`, scanner and `rustToTs` for enums in
  `packages/cli/src/crates.ts`, exact-path check in `packages/cli/src/rust.ts`. Tests:
  `crates/fyrqo/tests/data.rs` (TS text and JSON Schema for structs, tagged/untagged enums, renames, options);
  `packages/cli/test/crates.test.ts` (fast path equals the macro output for the same fixtures, kept in
  `packages/cli/test/fixtures`).
- [x] **9. Rust routes.** `routes.rs` generation in `packages/router/src/typegen.ts`, `fyrqo::routes!()` in
  `crates/fyrqo-macros`, `fyrqo::Route` and `page_loader`/`page_action`/typed `api` in `crates/fyrqo/src/app.rs`,
  `#[fyrqo::loader]` scanning in `packages/cli/src/crates.ts`. Tests: `crates/fyrqo/tests/app.rs` (typed loader
  serves a page; params struct), generator snapshot.
- [x] **10. Docs and codemod.** `docs/guide/routing.md` (route ids, `href`, `search`), `data-loading.md`
  (`PageProps<'…'>`, `RequestContext<'…'>`), `navigation.md` (`href`), `api.md` / `openapi.md` (route-id keys,
  typed `json`), `realtime.md` (`connect('chat')`), `rust-backend.md` (`Data`, routes), `project-structure.md`
  (`.fyrqo/types/routes.d.ts`); starter in `packages/create-fyrqo/template` then
  `bun scripts/export-templates.ts ../templates`; codemod in `packages/cli/src/migrate.ts`; changeset.

## Resolved questions

1. **Spelling of ids.** One spelling: the bracket pattern the scanner computes (`'/blog/[slug]'`). No `:slug` alias.
2. **`href` and endpoints.** `href` takes any page **or** endpoint id, whatever its methods: links to downloads and
   feeds are the common case, and a link to a `POST`-only endpoint is a 405 at run time, not worth a method-aware
   type.
3. **Invalid search default.** `'defaults'` (`INVALID_SEARCH`): bad keys are dropped and their defaults applied, so a
   shared link with a stale parameter still renders. `routes.invalidSearch: '400'` answers with the same problem
   response as `route()`.
4. **The legacy generic form.** Kept, not deprecated: `PageProps<Data>`, `LayoutProps<Data>` and
   `RequestContext<Params>` stay the way to type props in shared components outside `src/routes`, which belong to no
   single route. The dispatch on "a string literal starting with `/`" keeps both forms apart. The docs and the starter
   use route ids in route files; `fyrqo migrate typed-routes` rewrites the `ReturnType<typeof loader>` dance.
5. **`#[fyrqo::loader]` for TSX pages.** Not in this RFC. Rust data reaches TSX pages through `rust:` functions called
   from TS loaders, typed exactly by `#[derive(fyrqo::Data)]`; Rust-only apps get typed `page_loader`/`page_action`/
   `endpoint` on `AppBuilder` with the generated route types. A scanned `#[fyrqo::loader]` can be added later without
   changing anything here.
6. **Where `href` lives.** In `@fyrqo/router` (portable, no DOM, usable on the server), exported from the root `fyrqo`
   entry and from `fyrqo/navigation`. `@fyrqo/dom` gains no dependency.

Decisions taken while implementing:

7. **Layouts carry their params.** `Layouts['/blog']` is `{ params; module }`: a layout loader's
   `RequestContext<'/blog'>` gets the params of its folder's pattern, the only ones every route below it shares.
   `RequestContext` and `LayoutProps` accept layout ids; `search` is `{}` for layouts.
8. **Search parsing without a server dependency.** The search schema is the `s` builder of `@fyrqo/openapi`. The
   generated server entry passes `parseSearch` (from `@fyrqo/openapi`) to `createHandler` when a route module exports
   `search`, so `@fyrqo/server` stays free of a schema dependency. The Rust runtime reads the same schemas from
   `operations.json` (keys `SEARCH <pattern>` for pages and endpoints).
9. **The exact path for `Data`.** The build does not run compiled Rust to print `ts()` (a Workers build is Wasm and
   cannot run at build time). Instead one fixture, `crates/fyrqo/tests/fixtures/data.rs` with its expected output
   `data.json`, is checked by both the derive (`crates/fyrqo/tests/data.rs`) and the fast scanner
   (`packages/cli/test/crates.test.ts`), so the two cannot drift without CI failing. Field types must implement
   `fyrqo::Data` (std types, containers and other derived types do); recursive types are not supported by
   `schema()`.
10. **Example type checks.** Each example fills `Routes` with its own routes, so `bun run typecheck` checks the
    examples with their own `tsconfig.json` (extending the root one for the workspace paths) after the root project,
    which no longer includes them.
11. **The route trait is `fyrqo::router::Route`.** `fyrqo::Route` already names the runtime's route struct (used by
    the generated app code), so the trait lives in `fyrqo::router`, next to `build_path`. `routes.rs` wraps its types in
    `pub mod routes`, so `fyrqo::routes!();` at the crate root gives `routes::BlogSlug`. The typed builder method for
    endpoints is `endpoint::<R, _, _>(method, f)` (`api` keeps its `&str` form). Generic `Data` types are not
    supported by the derive yet.

## Unresolved questions

None.
