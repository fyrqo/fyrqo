# RFC 0014: Before-paint scripts

- Start date: 2026-12-11
- Author(s): axxra
- Status: implemented (2026-12-14; accepted 2026-12-11, when the maintainer approved the plan that includes it)
- Tracking issue:

## Summary

Apps and libraries write small typed modules that run in `<head>` before the first paint: they read what only the
browser knows (storage, cookies, media queries) and put it on the page (`<html>` attributes, CSS variables, a value
for the runtime) so the first frame is already right. The build bundles each one into a minified inline script,
checks its size, hashes it into the CSP, and both runtimes write it into every page. A persisted store can
declare which fields to reflect, and the build writes that script for it. A store also declares who owns its state
(the server or the device), which decides what its first render shows.

## Motivation

Whatever a page shows from browser-only state flashes: the server (or the prerendered file) draws the default, then
the right state arrives once JavaScript runs. Colour mode, a theme or surface, a collapsed sidebar, the last tab,
a dismissed banner, a "code in TS or JS" switch.

Fyrqo covers part of this. `preference()` renders one value from a fixed list as an `<html>` attribute, from a
cookie on the server and from `localStorage` on prerendered pages. Everything else is hand-written today:

- **www.fyrqo.com** writes its no-flash script as a string in `app.head`. The script reads the envelope
  (`{ v, d }` under `fyrqo:prefs`) that `defineStore('prefs', …, { persist })` writes, so it duplicates the
  store's storage format. It's untyped and untested, and a mistake in it breaks every page silently.
- **www.prismora.design** has its own (`noFlashScript` from Prismora), and its header still draws twice. The
  elements start from defaults and learn the state after they upgrade.
- An app that wants anything else (a value that isn't from a fixed list, a media query such as "system" colour
  mode, a CSS variable, a store's saved state) has no supported way.

What's missing is the mechanism. The policy (which state, which attribute) belongs to the app or the UI library,
as the theme does to Prismora.

## Detailed design

### 1. Before-paint modules

```ts
// src/before-paint.ts
import { beforePaint } from 'fyrqo/before-paint'

export default beforePaint(({ root, store, media, ready }) => {
  const prefs = store<{ mode: 'light' | 'dark' | 'system'; surface: string }>('prefs')
  const mode = prefs?.mode === 'system' || !prefs ? (media('(prefers-color-scheme: dark)') ? 'dark' : 'light') : prefs.mode
  root.dataset.mode = mode
  if (prefs?.surface) root.dataset.surface = prefs.surface
  // After the document is parsed, before islands start: mark the saved choice in static markup.
  ready(() => {
    for (const b of document.querySelectorAll('[data-mode-option]'))
      b.setAttribute('aria-pressed', String(b.getAttribute('data-mode-option') === (prefs?.mode ?? 'system')))
  })
})
```

```ts
// fyrqo.config.ts
export default defineConfig({
  app: { beforePaint: ['./src/before-paint.ts', '@prismora/elements/theme/before-paint'] },
})
```

- `app.beforePaint` lists modules: paths in the app, or package specifiers, so a UI library ships its own.
  A module default-exports `beforePaint(fn)`.
- `fn` gets a small context. All of it is inlined into the script; nothing loads at run time:

  | Member | What it does |
  | --- | --- |
  | `root` | `document.documentElement` |
  | `local(key)`, `session(key)` | The stored string, or `null`; never throws (storage off, private mode) |
  | `json(key, storage?)` | The stored value parsed as JSON, or `null` when missing or invalid |
  | `store(id)` | The saved data of `defineStore(id, …, { persist })` (local or session storage), checked against its `version`, or `null`. The storage key and envelope stay Fyrqo's |
  | `cookie(name)` | A cookie's value, or `null` |
  | `media(query)` | `matchMedia(query).matches` |
  | `ready(fn)` | Runs `fn` once the document is parsed, before islands start |
  | `set(name, value)` | Hands a JSON value to the runtime: `bootValue(name)` from `fyrqo/store` reads it (below) |

- **Build.** Each module is bundled for the browser, as an IIFE with no imports left, minified. It's wrapped so
  an exception only skips that script (it's logged in development). Then it's checked:
  - Over `BEFORE_PAINT_MAX_BYTES` (default 2048, in `defaults.ts`; `app.beforePaintMaxBytes` changes it), the
    build fails: these scripts block rendering.
  - An `import()` left in the output, or top-level `await`, fails the build.
  - IndexedDB is never offered: it's asynchronous, and the first paint can't wait for it.
- **Output.** The scripts go into the client manifest (`beforePaint: string[]`, a spec field shared with Rust).
  Both runtimes write them at the same place, byte for byte: after the charset and viewport, after Fyrqo's own
  preference and locale scripts (so a module can read those attributes), and before any stylesheet. This holds on
  every page, server-rendered and prerendered alike.
- **CSP.** Inline scripts are already hashed into `script-src` (`inlineScripts`). These need nothing new; a test
  makes sure.
- **Client navigation.** The router keeps head scripts whose markup doesn't change, so they run once per document.
  Their `<html>` attributes stay across in-place navigations. A module that must run again on each navigation
  listens to `fyrqo:navigate-end` itself; the docs show how.

### 2. Reflecting a persisted store, with no script to write

The common case needs no module at all:

```ts
export const prefs = defineStore('prefs', () => ({ mode: signal<Mode>('system'), surface: signal('flat') }), {
  persist: {
    version: 1,
    reflect: {
      mode: { attribute: 'data-mode', omit: ['system'] }, // `system` leaves it off: CSS follows the device
      surface: 'data-surface',
    },
  },
})
```

- `reflect` maps fields to `<html>` attributes (a string) or `{ attribute, omit? }`. It can also map to a CSS
  custom property (`{ property: '--sidebar-width' }`).
- The build finds stores that declare `reflect`, the same way it finds `preference()`. It writes their
  before-paint script, so there is no hand code and no copy of the storage format.
- At run time the store keeps the attributes in step with its fields, so the app's own `effect` goes too.
- Only `local` and `session` stores can reflect (they're synchronous). Any other storage is a build error.

### 3. Starting islands from the browser's state

Islands on a prerendered page were rendered with the default, so a field that only the browser knows changes the
markup once they start. Two parts make that a single update before the first frame that matters, instead of a
visible second render:

- `bootValue<T>(name): T | undefined` (from `fyrqo/store`) reads what a before-paint module passed to `set()`. A
  store's setup can start from it, so a persisted store hydrates with its saved data at creation: one patch when
  the island adopts the server HTML, not a render followed by a load.
- **Guidance in the docs:** for anything visible before islands start (pressed state, open panels, layout), use an
  `<html>` attribute and CSS. JavaScript state can't be in a prerendered file, and the docs say so.

UI libraries follow the same rule. Prismora's elements read the attributes the theme's before-paint module set,
in their first render (`pm-theme-switch` starts from `<html data-mode>`), so upgrading changes nothing you can see.
That part is Prismora's work; Fyrqo provides the hook.

### 4. Which state a store starts from: the server's or the browser's

Today a persisted store applies the server's snapshot (`fyrqo-state`), then its saved copy, so the browser always
wins. That's right for state the device owns, and wrong for state the server owns: a cart or a profile kept in the
database would show the stale copy from the last visit over the fresh one the server just rendered. So who owns
the state becomes a declared choice:

```ts
defineStore('prefs', setup, { persist: { source: 'storage' } })  // the default: the device owns it
defineStore('cart', setup, { persist: { source: 'server' } })    // the server owns it; storage is a cache
defineStore('notes', setup, {
  persist: { source: (server, saved) => (saved.updatedAt > server.updatedAt ? saved : server) },
})
```

| `source` | First render in the browser | Real-world use |
| --- | --- | --- |
| `'storage'` (default, today's behaviour) | The saved copy, else the server's snapshot | Theme, layout, dismissed banners, unsent drafts |
| `'server'` | The server's snapshot when the page has one, and it overwrites the saved copy. Without one (a prerendered page, offline) the saved copy shows until fresh data arrives | Cart, profile, anything in the database |
| `(server, saved) => data` | What the function returns, given both (`undefined` when one is missing) | Newest-wins sync across devices, merging a guest cart into a signed-in one |

- In development, when a store's first browser state differs from what the server rendered into an island, the
  console says so once: the island will change after it starts. It names the store and the fields, and suggests
  `source: 'server'`, `reflect`, or a before-paint module.
- `resource()` gets the same idea for API data:
  - `initial` (for example from the page's loader) takes precedence over its `cacheKey` copy, which may be older.
  - `staleTime` (milliseconds) skips the refetch on start while `initial` is that fresh, so a page rendered with
    the data doesn't fetch it again at once.

### 5. `preference()` stays

It's still the way to get a value the server must know (a cookie, rendered into the first HTML of a dynamic
page). Its generated prerender script becomes one of these before-paint scripts internally. Its behaviour is
unchanged.

## Cost

- Client runtime: 0 bytes for apps that don't use it. `bootValue` is a few bytes in `fyrqo/store`, within its
  budget (to be checked with `bun run size`).
- Each page carries its before-paint scripts (typically 200–600 bytes before compression), capped by the build.
- SSR: string concatenation of prebuilt scripts; nothing per request.
- Both runtimes: one manifest field and one write position. The parity tests cover it.

## Alternatives

- **Raw strings in `app.head`** (today): untyped, unminified, untested, and they copy storage formats. They stay
  possible.
- **Cookies only**: they don't work for static hosting, and they send state on every request.
- **Hiding the page until JavaScript runs**: it hurts LCP and fails without JavaScript.
- **Generalising `preference()` only**: it can't express media queries, CSS variables, several fields at once or
  a library's own logic.

## Adoption

Additive; nothing breaks. www.fyrqo.com moves its no-flash script to `reflect` plus a small module for the
`aria-pressed` marking. Prismora ships `@prismora/elements/theme/before-paint`, which its site and apps list.

## Implementation plan

1. `fyrqo/before-paint`: `beforePaint()` and the context type (the helpers inlined), with unit tests.
2. Build: resolve, bundle, minify, size and `import()` checks, the manifest field. Spec def → TS types, JSON
   Schema, Rust.
3. Both runtimes write the scripts. Tests in `test/server` and the Rust app tests, and a TS ↔ Rust parity
   example.
4. `persist.reflect` in `defineStore` (build detection, generated script, runtime sync) and `bootValue`.
   `persist.source` (with the development warning), and `resource()`'s `initial` precedence and `staleTime`.
5. A browser e2e on a prerendered page with a saved state. The first frame has the attributes (checked with no
   JavaScript run after the head), the CSP allows the scripts, and in-place navigation keeps the attributes.
6. Docs: a "Before first paint" section in `persistence.md`, `config.md` (generated), and the API reference.
   A changeset.
7. Migrate www.fyrqo.com; Prismora adds its module, and its elements read the attributes first (see 3).

## Decided

- **The name** is `beforePaint`.
- **`ready()`** runs once per page load. After an in-app navigation, a module listens for the router's navigation
  event if it needs to run again.
- **The helpers are named exports of `fyrqo/before-paint`**, not a context passed to `fn`: a bundler drops the
  ones a module doesn't import, so a script that only sets an attribute carries no storage reader. `root()` is a
  function, so importing the module outside a browser (a test) doesn't touch `document`.
- **`store(id, { storage, key, version, maxAge })`** returns `Record<string, unknown> | null`, read with the same
  `openEnvelope` the store uses (`store/envelope.ts`): one format. A module narrows the fields itself.
- **The default limit is 4096 bytes**, not 2048: reading a store's saved copy brings the deserializer of typed data
  (Dates, Maps, `undefined`…), about 2 KB minified and 977 bytes with brotli, which left no room for the app's own
  code. A script that only reads storage or media queries stays in the tens of bytes.
- **`ready(fn)`** listens to `readystatechange`: the document turns `interactive` before deferred and module scripts
  run, so `fn` runs before islands start.
- **The nonce goes on the tag only**: the script's text is the module's, which `withNonce` would rewrite where it
  says `<script`. The build escapes `</script` and `<!--` in it.
- **`reflect(el, target, value)`** is exported too: the generated `persist.reflect` script and the store's own
  update use it, and so can a module.
- **Reflected stores are found as preferences are**: `defineStore` registers them on the server, and the build
  reads both registries with one import of the server bundle.
