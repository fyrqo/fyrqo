# fyrqo

## 0.10.0

### Minor Changes

- 7d4a6bc: The control-flow components and `<Image>` follow their data once an island is live (findings 73 to 77 of the GPT audit of 2026-12-12). Each kept something from an earlier value, so a screen that changes records could show one record and act on another.
  
  - **`<Show>` with a function of the value.** `<Show when={user.value}>{(u) => …}</Show>` ran the function once while `when` stayed truthy. **Before:** changing `user` straight from Ada to Bea left the label on Ada, and a button in it still acted for Ada (only a change through `null` rendered Bea). **Now:** another truthy value (another object, or `1` to `2`) calls the function again and disposes what the previous call rendered. JSX children still render once while `when` stays truthy.
  - **`<For>` takes a `key`** (RFC 0016, part 3). The number `<For>` passes is the row's position **when the row was created**: rows are kept when the list is reordered, so after `[A, B]` became `[B, A]`, a handler reading `rows[index]` in the first row (now B) reached A. The guide now says what that number is. With `key={(row) => row.id}`, rows are matched by key, not object identity, and `children` gets the item and the row's current position as accessors: `{(row, index) => <li>{index() + 1}. {row().name}</li>}`. A refetched list (new objects, the same keys) keeps each row, its focus and what was typed into it, and updates only what changed; two items with the same key get a row each, in order. Without `key` nothing changes, and the types follow the props, so existing code compiles as before. The server and the Rust runtime render a keyed list as they render any list (`KeyedForProps` is exported for its props).
  - **`reset()` of an `<ErrorBoundary>`.** **Before:** when the children failed in their first render, Retry did nothing: no new attempt, and the fallback stayed, unless something the children read had changed. **Now:** each `reset()` renders the children again exactly once, whether they failed while rendering first, again on a retry, or in an update after mounting. A `reset` kept from an earlier fallback does nothing once the children render.
  - **`<Await>` in the browser.** **Before:** when the value changed from request A to request B, A settling after B rendered B's region again: a newer record's unsaved input was replaced by a new, empty one. **Now:** only the current value's outcome renders the region again. An older promise that resolves or rejects later is ignored, and the region renders again only when its value changes or that value's promise settles. The streaming guide now says how waiting works in the browser: each `<Await>` shows its own `fallback`, and a `<Suspense>` fallback is the server's.
  - **`<Image>` in an island.** **Before:** it computed its markup once, so bound `src` and `alt` kept the first record's while a native `<img>` beside it moved on. **Now:** the same `<img>` follows `src`, `alt`, the dimensions and `srcset`, and it becomes a `<picture>` (or back) when the source changes between a plain and a responsive image. The server's markup, its automatic priority image and hydration are unchanged.
  
  The client runtime grows by 150 bytes (3,682 to 3,832 B brotli; its budget goes from 3.6 KB to 3.75 KB). `<Image>` grows by 113 bytes (1,355 to 1,468 B, inside its 1.5 KB budget).

### Patch Changes

- c34321e: TypeScript compiled to Rust gives the answer TypeScript gives, or the build stops at the expression and says what to write instead (findings 64 to 66 of the GPT audit of 2026-12-12). Each case built and answered HTTP 200 on both servers, with a different body from the native binary.
  
  - **Optional chains over method calls.** A `?.` that found `null` or `undefined` only skipped the next step, so the methods after it ran on the missing value. **Before:** with no `?city=`, `city?.trim().toLowerCase() ?? 'all'` gave `"undefined"` in Rust (`"all"` in TypeScript) and `city?.split(',') ?? ['all']` gave `["undefined"]`, which could narrow a report to a city called "undefined". **Now:** a `?.` that finds a nullish value ends the whole chain with `undefined`, the arguments of later calls included, as ECMAScript does; members, computed members (`a?.[i]`), methods and array callbacks alike, nested chains each on their own. `?.()` stops the build: every function portable code can call exists. With them, `ctx.url.searchParams.get(name)` and `ctx.request.headers.get(name)` are `null` for a missing name in Rust too (they were `undefined`, so `=== null` was false and JSON left the key out), and a ctx field read further (`ctx.locals.user.name`, `ctx.params.id.length`) reads that property: it gave the whole `user`, and the id itself.
  - **`new Date(text).toISOString()`.** The text was converted to a number, so every date string gave `1970-01-01T00:00:00.000Z`: `new Date('2026-12-12T15:15:30+05:30')` was the epoch, not `2026-12-12T09:45:30.000Z`. **Now:** a string is read in the ECMAScript date-time format, as JavaScript reads it: `2026-12-12` (UTC), `2026-12`, `2026`, `±YYYYYY` years, `THH:mm`, seconds, any number of fraction digits, `Z` or `±HH:mm`, `24:00`, a day past the month's end rolling over, and the limits of a Date. A number is cut towards zero (`new Date(-1.5)` was a millisecond early). An Invalid Date throws a RangeError, as `toISOString` does (it gave 1970). A date-time without an offset is local time in JavaScript, and the Rust runtime does not know the server's time zone, so it throws there, as text outside the format does (each engine reads that its own way); written as a literal, either one stops the build, as does `new Date(year, month, …)`, whose second argument was dropped. One grammar is checked against the JavaScript engine for both runtimes (`crates/fyrqo/tests/fixtures/dates.json`).
  - **`date()` and `toTime()` from `fyrqo/fmt`** read one grammar on both runtimes, now written in their documentation. Rust refused an offset after a date alone (`2026-12-12Z` was `Invalid Date`, `2026-12-12` in TypeScript) and took a colon anywhere in an offset (`+0:200`); TypeScript read the years 0 to 99 as 1900 to 1999, wrote `NaN-NaN-NaN` for a time past a Date's range, and threw for a value that is no number or string, where Rust gave `Invalid Date`.
  - **`split('')`** gave the UTF-16 units of the text, and Rust held half of an emoji as U+FFFD: `'Order 📦 paid'.split('').join('')` gave `Order �� paid`. **Now:** `split('')` stops the build, with `[...text]` (characters, the same on both runtimes) as what to write instead. A separator only known when the code runs that turns out empty throws where JavaScript's answer would hold such a half; for text without one, and for every other separator (next to an emoji, around one, at a limit), the answer is JavaScript's.
  
  The client bundles do not change. `fyrqo/fmt` grows by 62 bytes minified (42 gzip).
- c0a05d9: A form saved after client navigation sends the record on screen, and a slow navigation that fails keeps the page it left (findings 57 to 61 and 70 of the GPT audit of 2026-12-12).
  
  - **Fields outside the form.** A field tied to a form with `form="order"` (before the form or after it), and a file chosen in one, kept what was typed for the previous record: the router only reset the fields inside a form that changed. **Before:** after a link from `/invoices/1` to `/invoices/2`, Save sent invoice 1's extra text and its `invoice-one.pdf` with invoice 2. **Now:** a field's record is its form owner's, wherever the field is; a hidden field tied that way counts as one of the form's own, and a file is dropped when the record changes. The same record (a refresh, an answer on the same page) keeps the draft.
  - **Checkboxes and radios without a `value`.** Taking the next record's defaults wrote `value=""` on them. **Before:** a box checked on the second record sent an empty value, and an action comparing it with `'on'` saved `false`. **Now:** they keep the `value` the server sent, none included, and a missing `value` and an empty one are different defaults.
  - **Form-associated custom elements** (a component library's field that sends its value through `ElementInternals`, such as Prismora's) kept the previous record's live value when both records sent the same default. **Now:** at a changed record (its form goes elsewhere or carries another hidden id, or its form owner changed), such an element is replaced by a fresh one, which starts from the default the server sent. On the same record it is left alone, with what was typed into it.
  - **A slow navigation that fails.** Once the `+loading` page showed, the page under it had been taken out, which disposed its islands: when the navigation failed and a `fyrqo:navigate-error` handler kept the visitor on the page, the editor came back mounted again, with its draft lost. **Now:** the page under the `+loading` page stays in place, hidden (the outlet shows only the placeholder, through a slot of its shadow root; the placeholder's markup now sits in a `<div slot="fyrqo-loading">` with `display: contents` inside the outlet), and comes back as it was. When the next page arrives, the page under the placeholder is morphed into it as without one: an island both pages have lives on, as after a fast navigation, and one that goes is disposed once.
  - **Fields named like the form's properties.** The submit handler read `form.action` and `form.enctype`, which are the form's fields of those names when it has them. **Before:** a hidden `name="action"` sent the POST to `/[object HTMLInputElement]`, and a field named `enctype` turned a multipart form into a URL-encoded one. A field named `id` made the morph take the form for another one on every page, so a form answered on its own page lost what was typed in it. **Now:** the router reads the attributes. The button's `formaction`, `formmethod`, `formenctype` and `formtarget` still come first; a relative `formaction` is now resolved against the page's `<base href>` as the browser does (it was resolved against the page's address), and a `method` other than `post` or `dialog` is sent as `GET`, as the browser sends it (it was sent with that method).
  - **`searchParam()` and client navigation.** It followed Back and Forward only. **Before:** a toolbar island that stayed mounted while a link changed `?filter=due` to `?filter=paid` still showed `due`. **Now:** it reads the URL when a navigation ends (`fyrqo:navigate-end`), so a refused or overtaken navigation changes nothing and a redirect gives the final URL; its listeners go with the island.
  
  No option or export is added, and neither server changes: what the server received in the first, second, third and fifth cases was checked on the TS and the Rust server alike. The client router grows by 452 bytes (5498 to 5950, 5.37 KB to 5.81 KB brotli; the budget goes from 5.38 KB to 5.82 KB), and the store with its helpers by 21 bytes (2750 to 2771; budget 2.70 KB to 2.71 KB).
- 2609623: Stores, resources, realtime calls and the page cache keep what was saved and send what was asked once (findings 62, 63, 67, 68, 69, 71 and 72 of the GPT audit of 2026-12-12).
  
  - **Resources that share a `cacheKey`.** Each kept its own idea of which fetch was the latest, while their data was one. **Before:** two islands with `cacheKey: 'orders-grid'`, the first answering late with an old snapshot, both showed the fresh result, then the old one, and the session cache kept the old one. **Now:** resources under one key share `data`, `loading` and `error`, and the fetch started last, by any of them, is the one applied; an older answer arriving later is dropped.
  - **Two app versions in two tabs.** Messages between tabs carried no version, so a tab merged another version's fields as they were. **Before:** during a deploy, the previous release's tab saved 25 dollars and the next release's tab, which keeps cents, showed 25. **Now:** each message carries the store's `version`, and a tab takes only messages of its own, before any field or its clock moves; a message from an earlier Fyrqo, without a version, is ignored too. Each tab keeps its values until it is reloaded, and `migrate` upgrades the saved copy when a newer tab loads it.
  - **Saving off from the start.** An edit made while `enabled` was false removed the saved copy. **Before:** with `units: 'imperial'` and `lang: 'fr'` saved, changing only the units deleted both, and granting left English. **Now:** only switching saving off removes the copy; edits made while it is off stay in memory and are merged with the saved copy when it is granted.
  - **A custom `StorageDriver` that fails.** **Before:** a `get` that threw made `useStore` throw, one that rejected was taken for "nothing saved" and the next edit wrote the defaults over the copy, and a `set` that failed left an unhandled rejection. **Now:** a failure, thrown or rejected, is reported to the page's `error` event (`reportError`); after a failed read nothing is written over the copy until a read works, and after a failed write the next change writes every field again.
  - **Realtime calls before the connection is open.** **Before:** a call that timed out while waiting for the server's `hello` was still sent when the `hello` came, so a retry ran it twice; and with an IPC transport whose link was ready before the `hello`, the first call was never sent. **Now:** a call that times out or meets `close()` before it left is never sent; one made while connecting waits through a reconnection, within its timeout; the waiting frames leave once both the link and the `hello` are there, in either order. A call that was sent and then timed out or lost its connection still fails, and may have run: retry a mutation with an id the channel checks (the realtime guide shows how).
  - **A page cache store that answers late.** **Before:** when `revalidatePath` came while a render's write was being answered, that render deleted the page's key once the answer came, removing the newer copy a later render had stored in the meantime. **Now:** the writes of one page are made in order, on the TS server and the Rust runtime alike: a later render's write waits for that answer and the delete after it.
  
  No option or export is added. The store grows by 47 bytes (1750 to 1797 brotli; budget 1.75 KB to 1.76 KB), and the store with its helpers by 95 bytes (2771 to 2866; budget 2.71 KB to 2.80 KB).

## 0.9.1

### Patch Changes

- c81a580: What is chosen inside an open menu, dialog or drawer stays chosen (client navigation).
  
  The client router gives an open `popover`, `<dialog>` or `historyLayer` a history entry, so Back closes it, and steps back over that entry when the overlay is closed another way. That step arrives a moment later. A link followed by the same click that closed the menu raced it: when the new page arrived first (a page fetched ahead, or a fast server), the router wrote the page's entry over the menu's, and the late step then walked back out of it. **Before:** the visitor chose "Changelog" in a header menu, saw it, and a moment later was on the page they came from again, with the changelog one Forward away. The same happened to a form sent from a dialog that closes on submit, to a link on the page clicked while a menu was open (the click dismisses the menu), and to a link in a drawer that lets go of its `historyLayer` as it closes. **Now:** the navigation waits for that step, and the page chosen gets one entry on top of the page it was chosen on. Back from it is that page with the overlay closed, Forward is the page chosen.
  
  Three neighbours of it are fixed with it:
  
  - **A menu inside a drawer.** A link in the inner overlay left the outer one's entry in history: on the way back from the new page, one press of Back did nothing. Every entry of an open overlay is now left, in one step, before the page gets its own.
  - **A link to a place on the same page (`#id`) inside an overlay.** The browser added the place's entry on top of the overlay's, a modal dialog stayed open over the place it had scrolled to, and Back led to the entry of a menu that was no longer there. The overlay is now closed and its entry left first: the page scrolls to the place, which is one entry, and `:target` matches it.
  - **`refresh()` and `navigate(href, { replace: true })` while an overlay is open** replaced the overlay's entry and left the page's own under it. They now replace the page's entry.
  
  Nothing changes for an app without overlays, and no option or export is added. A navigation out of an overlay that is still open now takes one step back in history before it writes its entry (a few milliseconds), where it used to replace the overlay's entry at once. The client router grows by 69 bytes (5394 to 5463, 5.27 KB to 5.33 KB brotli; the budget goes from 5.28 KB to 5.35 KB).

## 0.9.0

### Minor Changes

- 6a19af3: `assetsPrefix` moves the files the build writes, and the URL prefix they are served under, from `/_fyrqo/` to a path of your choice: island code and shared chunks, the stylesheet with its fonts and images, the images `<Image>` encodes (`img/`), the catalog chunks of translated islands (`i18n/`), the client router and its loading pages. Both runtimes follow it: `server.static.immutablePrefix` defaults to it, and the service worker and the adapters' `_headers` and routing rules use it. With the default, a build writes what it wrote before. Realtime channels stay at `/_fyrqo/ch/<name>`, which is part of the protocol with clients built elsewhere.
  
  Adapter authors: the context has `assetsPrefix`.
- 2b5fe4d: The Cloudflare adapter has two more options:
  
  - `worker`: the Worker module (queues, crons, Durable Objects), relative to `srcDir`. Default `worker.ts`. Messages name the file in use.
  - `maxGzip`: Rust Workers: the gzip size over which the build warns. Default 3 MiB, the free plan's limit; set `10 * 1024 * 1024` on a paid plan.
  
  An adapter can now name files that run only on the server (`serverOnly`); the build fails when browser code imports one. `src/worker.ts` is guarded this way when the Cloudflare adapter is set, and no longer in apps that deploy elsewhere.
- 6df4998: The folders Fyrqo reads by convention can be renamed: `routesDir` (default `routes`), `channelsDir` (`channels`) and `hooksFile` (`hooks`), each a place inside `srcDir`, on both runtimes. On the Rust runtime a file is the middleware module or a channel by where the app keeps it, so a `hooks.ts` elsewhere in the sources is an ordinary module.
- 63f9ca0: `app.islands` sets when islands start loading: `visibleMargin` (how far outside the viewport a `client:visible` island starts, default `200px`), `idleTimeout` (the longest wait for an idle browser, default 2000 ms) and `idleFallback` (the wait in a browser without `requestIdleCallback`, default 200 ms). The build writes them into the island loader, so they add no bytes.
- 2e07545: Two ISR values become options: `app.isr.store.prefix` (the key prefix of cached pages in Workers KV, default `isr:`, in both runtimes) and `app.isr.maxHosts` (how many hosts `revalidatePath` remembers for a custom cache store without `keys()`, default 256). In the Rust Worker crate, `WorkersKvCache` is built with `WorkersKvCache::new(kv, prefix)`.
- 652d5bb: Seven values that were fixed are config options now, each with the value it had as its default:
  
  - `images.maxPixels`: the largest source image accepted (40 000 000 pixels).
  - `og.dir`: the folder of the link preview images in the output (`og`).
  - `icon.prefix`: the URL folder the app icons are served from (`/icons/`).
  - `i18n.fuzzyMatch`: how alike an old and a new source text must be for `fyrqo i18n extract` to keep the translation as `fuzzy` (0.6).
  - `pwa.offline.cachePrefix`: the name prefix of the service worker's caches (`fyrqo-`). Two apps on one origin need a prefix each, or each deletes the other's cache.
  - `preferences.storageKey`: the `localStorage` key reader preferences are mirrored to (`fyrqo-prefs`).
  - `preferences.guardTimeout`: the longest a prerendered page stays hidden while the head script swaps it for the reader's locale (300 ms).
- 3ad822c: Everything Fyrqo does without being asked now has a switch, on both runtimes, and the docs list them under "On by default" in the configuration reference. New options:
  
  - `app.viewport`: the content of the `<meta name="viewport">` tag, or `false` for no tag.
  - `app.etag: false`: no `ETag` and no 304 on pages and `json()` responses.
  - `app.islands.preload: false`: no `modulepreload` for `client:load` islands.
  - `server.static.etag: false` and `server.static.lastModified: false`: no validators on static files.
  
  Fixed: `fontPreloads: 0` preloaded every basic-Latin font of the stylesheet instead of none.
- fd356a7: Reader preferences (`preference()`) are mirrored to the `localStorage` key `fyrqo-prefs`, no longer `fyrqo:prefs`. A persisted store named `prefs` saves under `fyrqo:prefs` too, and each save erased the reader's preferences, so a prerendered page fell back to the defaults.
  
  On a statically hosted site, a reader's saved preferences are read from the new key, so they start from the defaults once. To keep the old key, set `preferences: { storageKey: 'fyrqo:prefs' }`. Sites that render on a server are not affected: they read the cookie.
- 8ded1b0: Three fixed values become options, in both runtimes: `realtime.maxQueuedBytes` (how many bytes of frames may wait for one client before it is disconnected, default 1 MiB), `i18n.crawlers` (the user agents never redirected by `Accept-Language`, replacing the built-in list) and `i18n.redirectStatus` (the status of the redirect to the detected locale, default 302).
- f5c4355: Server-only code and public environment variables (RFC 0015). The build now keeps the line between server and browser code, and [Server and browser code](https://www.fyrqo.com/docs/server-and-browser-code) lists exactly what the browser receives.
  
  - **Server-only modules.** A module is server-only when its file name ends in `.server.ts` or `.server.tsx`, when it is in `src/server/` (`serverOnly.dirs` changes the folders), when it imports the new marker `'fyrqo/server-only'`, or when it is `fyrqo/server`, `fyrqo/openapi` or an adapter. If an island reaches one, `fyrqo build` and `fyrqo dev` fail and print the import chain from the island to the module. `node:` and `bun:` built-ins fail the same way. A page file may still import them for its `loader`, `action`, `head` or `search`: those exports are removed from the browser build first (`search` is new on that list, so a page with a `search` schema and an island no longer ships the schema builder). Type imports are always fine.
  - **Public environment variables.** `import.meta.env.FYRQO_PUBLIC_X` works in any code and is inlined at build time, in server and browser code, on both runtimes (`env.publicPrefix` changes the prefix). Any other `import.meta.env.X` or `process.env.X` in your browser code fails the build, naming the variable and the file; `import.meta.env.DEV` and `process.env.NODE_ENV` stay.
  - **Declared variables.** `env: { public: { NAME: { required: true } }, server: { NAME: { required: true } } }` in `fyrqo.config.ts`: `fyrqo sync` types the public ones (`.fyrqo/types/env.d.ts`), a required public variable that is missing fails the build, and a required server variable that is missing stops the server at start, naming every one that is missing, in `fyrqo preview`, the Bun, Node and Deno servers and the Rust binary.
  - **Secret scan.** After the browser build, its files are searched for the values of your server variables (declared in `env.server`, or defined in your `.env` files; set at build time, 8 characters or longer: `env.scanMinLength`). A match fails the build, naming the variable and the file, never the value. `env.scan: false` turns it off.
  - **Large island props.** An island whose props serialize to more than 16 KB gets a warning in dev, on both runtimes: props are in the HTML of every page that renders the island. `app.islands.propsWarn` sets the size in bytes, and `0` turns the warning off.
  
  **Upgrading.** These builds worked before and fail now, each with a message that says what to change:
  
  | Your app | Now | Do this |
  | --- | --- | --- |
  | An island (or a module it imports) imports a `*.server.ts` file, a module in `src/server/`, `fyrqo/server` or `fyrqo/openapi` | The build fails with the import chain | Load the data in the page's loader and pass it as props, or fetch it from an endpoint. A helper both sides need moves out of the server-only module |
  | An island imports `node:` or `bun:` built-ins | The build fails with the import chain | Keep that code in a loader or an endpoint |
  | Browser code reads `process.env.X` or `import.meta.env.X` (it was `undefined` or threw in the browser) | The build fails, naming the variable and the file | Rename a public value to `FYRQO_PUBLIC_X` and read `import.meta.env.FYRQO_PUBLIC_X`; read anything else on the server |
  | A value from your `.env` file is written into island code | The build fails, naming the variable | Keep it on the server; if it is public, name it `FYRQO_PUBLIC_…` |
  | `src/server/` holds modules that islands import on purpose | The build fails with the import chain | Move them, or set `serverOnly.dirs` to other folders (`[]` for none) |
- 83d2a13: `workDir` in the config moves Fyrqo's work folder (`.fyrqo`: generated types, generated Rust, caches and the dev server's files) as a whole. Nothing changes for an app that doesn't set it.
  
  - The folder can't be inside `outDir`.
  - `rust.genDir` now defaults to `rust` in `workDir` (the same `.fyrqo/rust` as before, unless `workDir` is set).
  - An app with a Rust crate that moves the folder sets `FYRQO_WORK_DIR` in `.cargo/config.toml`, so `fyrqo::routes!()` and `fyrqo_worker::bindings!()` find it outside the Fyrqo CLI.
  - For adapter authors: `types` and `devPlatform` receive the work folder as `workDir`. The dev session's folder, which was `workDir`, is now `sessionDir`.

### Patch Changes

- a069f56: Six boundaries the earlier fixes left open. Found by the GPT audit of 2026-12-11, findings 01, 03, 04, 09, 17 and 25.
  
  - **Build cleanup (finding 01).** `outDir` is emptied by every build, and it was judged by how its path is written. It is now judged by where it really is: a symlinked parent folder that leads into the sources, or sources that are themselves a symlink, are refused like the folder they point to. The check also knows more of what the build reads: the Rust crate (`backend.crate` and the workspace members), `routesDir`, `channelsDir`, `hooksFile` and `serverOnly.dirs` wherever they really are, the translation catalogs, the files of `data`, the config file and `node_modules`. The build checks again just before it deletes, so a folder given to `build()` directly, or a symlink made after the config was read, is covered too. The Cloudflare adapter and the embedded Tauri app accept only a `dir` that is a folder of its own inside `outDir`, as the static adapter does; `dir: '../src'` used to empty the sources.
  - **Shared ISR pages (finding 03).** The render that is stored for everyone no longer sees the visitor who caused it. On the TS runtime it inherited that request's `ctx.locals`, so a page under `revalidate` that read `ctx.locals.user` stored the first visitor's page and served it to the rest; `ctx.locals` is now empty in that render, as it already was on the Rust runtime, and the request has no cookie or other header of the visitor's. **If a cached page's loader relies on something the hooks put in `ctx.locals`** (a database client, say), that render now fails, the page is not cached and every request renders it: create it where the loader can reach it without the hooks. On both runtimes, whether a request is answered from the shared copy is now decided before the cache is read: hooks that call `ctx.setHeader('cache-control', 'private')` (or `no-store`) or set a cookie before `resolve(ctx)` get that request a render of its own, with its `ctx.locals`, where it used to get the shared copy and lose the header. The guide says what a cached page is made from ([Rendering modes](https://www.fyrqo.com/docs/rendering#isr-incremental-regeneration)). Also on the Rust runtime: a page rendered for the request (`x-fyrqo-cache: MISS`) was sent with `Age: -1`; it is `0`.
  - **Offline cache (finding 04).** The service worker of `pwa` reads its own cache only: offline it searched every cache on the origin, so a page from another app there, or from an older build not yet deleted, could be shown. It follows the stored response's `Vary`, where it ignored it for pages: a URL that answers by `Accept` no longer shows one representation as the other. `precache` pages are asked for as pages (`Accept: text/html`); a URL with a page and an endpoint used to store the endpoint's answer. A response marked `private` is not kept, like `no-store`: the 0.8.1 release note said both and the worker checked `no-store` only. When a stored URL starts to answer `no-store` or `private`, its older copies are deleted as that answer arrives, at install as well. A copy reached through a redirect is stored as a plain answer, so a visit can be given it offline.
  - **Prefetched pages (finding 09).** With client navigation, the router now bounds what it fetches ahead. A prefetched page is let go by its own timer when `prefetchTtl` has passed; it used to stay until the next prefetch, so the last pages hovered stayed in memory for as long as the tab was open. At most 32 pages and 8 MB of HTML are held: past either, the oldest go first, and a request nothing waits for is stopped. Both limits are fixed for now (options for them need an RFC). The guide shows where `data-reload` is needed: at a security policy the router cannot know, set by a loader, the hooks, a proxy or the host. The client router grows by 101 bytes (5.17 KB to 5.27 KB brotli; budget 5.28 KB).
  - **Vercel static headers (finding 17).** A `null` in `headers` (a removal) now reaches the files Vercel's CDN serves. Its routes cannot take a header away, so the removal is written into the rule that sets the header: that route leaves out the paths where a later rule removes it, and a public file or prerendered page gets the same headers as the function's responses. Before, `'/embed/*': { 'X-Frame-Options': null }` under a `/*` rule that set it left the header on static files in `/embed/`. A removal that cannot be written this way stops the build with the rule and the files named: of a header Vercel adds to static files itself (`Cache-Control`, `ETag`, `Last-Modified`, `Accept-Ranges`, `Age`, `Content-Disposition`, `Access-Control-Allow-Origin`), on a path where a static file is.
  - **Static output with prefix locales (finding 25).** With `i18n.routing: 'prefix'` the build writes `index.html`, the page that opens the source locale from `/`. It replaced a `public/index.html` of the app's own (a language chooser, say) in the built output, without a word, in the static adapter and in hybrid prerendering, on both runtimes. The page is now part of the output plan that is checked before anything is written: a `public/index.html`, or a route that writes `index.html`, stops the build with both named. Give your page another name (`public/languages.html`). A build without a home page in the source locale writes no such page and leaves yours alone, as before.
- dcc417e: Seven fixes. Found by the GPT audit of 2026-12-11, findings 33, 36, 37, 39, 40, 45 and 52.
  
  - **ISR** (33): a page render that began before `revalidatePath()` no longer puts its result in the cache after it, in the TS and the Rust runtime. Its visitor gets the page it read; the next request renders the page again. This covers the path, its query-string variants and its copies in other locales.
  - **Cloudflare Pages** (36): a folder is excluded from the Function as a whole only when no route can match a URL inside it. `assetsPrefix: '/brand/assets/'` no longer hides the page at `/brand/profile`, and `public/blog/cover.png` no longer hides `/blog/[slug]`. Files now come before prerendered pages in `_routes.json`, and a shared folder with more files than the 100 rules allow is excluded as a whole with a build warning that names it.
  - **Persisted stores** (37): a field changed before an asynchronous storage read finishes is kept, merged with what the read returns, and saved.
  - **Persisted stores across tabs** (52): two tabs that change different fields of one store inside the save delay both keep both changes, and a field both changed ends with one value everywhere, also after a reload. Tabs now send the changed fields with a timestamp; a tab still running the previous version ignores the new messages (and the other way round) until it reloads.
  - **`--root`** (39): `fyrqo build --root apps/site` reads the `.env` files of `apps/site`, as a build run from that folder does, instead of the ones in the folder the command was run from. Variables of the real environment still win.
  - **`workDir` inside `srcDir`** (40): generated files there are no longer read as sources by the build's JavaScript check, and `fyrqo dev` no longer rebuilds because of its own output.
  - **tsconfig** (45): two presets that extend the same base are no longer reported as a tsconfig that extends itself.
- 81e93df: Hydration no longer writes a `style` the server already wrote: every element with a bound or spread `style` had it set again as its island started, with the same text, which a MutationObserver reports and the browser recalculates styles for.
- 8c2b1b7: Client navigation no longer starts the islands a second time on a page whose host adds a script before Fyrqo's (Cloudflare's email decoder does, on pages with text shaped like an address). The island loader was run again, and every island already on the page was hydrated by a second owner: lists were drawn twice or more, and one click was handled more than once. A script that only moved is now kept, and the loader runs once per document. The same happened without a host's script when a visitor went from a page with islands to one without and back. Found by the GPT audit (Prismora finding D1, Fyrqo finding 46).
- 62704d6: Eight fixes where the Rust runtime and the default build differed from the TS runtime. Found by the GPT audit of 2026-12-11, findings 21, 34, 38, 41, 42, 43, 44 and 54.
  
  - **Uploads** (21): on the Rust runtime, a file field of a `multipart/form-data` form reaches `await ctx.request.formData()`. `form.get(name)` used to be `null` for it; it is now a file with `name`, `type`, `size` and `lastModified`, read as text with `await file.text()`. Its bytes stay in the request body, which `server.limits.bodyBytes` bounds. `arrayBuffer()`, `bytes()` and `stream()` stop the build with a message. For Rust code of your own: `fyrqo::js::Value` has a new `File` variant, so a `match` on `Value` that lists every variant needs an arm for it.
  - **`fetch` in a loader** (34): the build error no longer recommends `ctx.fetch`, which does not exist. It names what works today: a `rust:` function, or `portable: false` for an app that runs on the TS runtime only. The guide no longer lists `fetch` as portable. The `setTimeout` and `setInterval` error names `await sleep(ms)`.
  - **`import.meta.env.DEV` and `process.env.NODE_ENV`** (38): a page that reads either no longer fails the portable check, and the Rust build gets the same values as the TS bundle: `false` and `"production"` in a build, `true` and `"development"` in `fyrqo dev`.
  - **Iteration** (41): on the Rust runtime, `for…of`, array spread and array destructuring read a string by code point (they read nothing before), and a value that is not iterable throws as in JavaScript instead of looping zero times. `xs.keys()`, `xs.values()` and `xs.entries()` on an array or a string return what JavaScript returns. An object literal, a number, `null`, a `FormData` or `ctx.url.searchParams` in those places stops the build.
  - **Key order** (42): on the Rust runtime, `Object.keys`, `Object.values`, `Object.entries`, spread and JSON output list an object's integer keys first, in ascending order, then the others in insertion order.
  - **`replaceAll`** (43): on the Rust runtime, `$$`, `$&`, `` $` `` and `$'` in the replacement are filled in as JavaScript fills them, and an empty pattern matches between UTF-16 code units.
  - **Rounding** (44): on the Rust runtime, `Math.round` is exact next to a half (`0.49999999999999994` is `0`), rounds a negative half toward +∞ and keeps `-0`; `toFixed` keeps the sign of a negative number that rounds to zero (`(-0.001).toFixed(2)` is `"-0.00"`).
  - **White space** (54): on the Rust runtime, `trim()`, `parseFloat` and `Number(string)` use JavaScript's white space: a byte-order mark (U+FEFF) is trimmed, U+0085 is not. `ctx.request.text()`, `ctx.request.json()` and a stored file's `text()` drop a leading byte-order mark, as `fetch` bodies do.
- 63ce826: Client navigation keeps what the visitor did. Found by the GPT audit of 2026-12-11 (findings 35, 47, 48, 49, 50, 51, 53, 55 and 56).
  
  - **A guard that says no finds the page untouched (finding 47).** A `beforeNavigate` guard that took longer than `showAfter` to answer was asked while the `+loading` page had already replaced the content: the editor's island was disposed, and a visitor who chose to stay found the draft gone. The `+loading` page now waits for the guards; progress (`data-nav`, `navigation.state`) shows meanwhile.
  - **Saving a second record sends that record (finding 48).** The morph kept a field it found again and only updated its attributes, so a field edited on `/records/1` still held the edit on `/records/2` (`value` "Ada draft", default "Bea"), and Save there sent the first record's draft. A field now keeps what was typed only while the server sends the same thing for it: the same default, name and type, in a form that goes to the same address with the same hidden fields. Otherwise it shows what the server sent, and a chosen file is dropped. `refresh()` and a form posted back to its own page keep a draft, as before.
  - **A `<details>` the visitor opened stays open from page to page (finding 53).** The next page's markup had no `open`, so the morph removed the one the visitor had just set, though the guide promised it would stay. `open` on a `<details>` or `<dialog>` is now the visitor's while the server sends what it sent before, and the server's once it sends the other. A `<dialog open>` the server sends is no longer closed and opened again by every navigation, and stays dismissed once dismissed.
  - **Refusing Back or Forward leaves history in its order (finding 49).** A guard that refused a traversal was followed by `history.pushState()` for the page on screen, which cut off or reordered the entries after it: after 1 → 2 → 3, Back to 2 and a refused Forward, Forward was dead and Back opened 3. Each entry now knows its place (`fyrqoIndex` in its state), and a refused step is walked back with `history.go()`.
  - **Forward returns to the reading position, as Back does (finding 50).** The position was saved only before the router's own push, so a page left with Back had none for Forward: after reading record 2 at 1,470 px and going Back, Forward opened it at the top. The entry on screen now keeps its position up to date (on `scrollend`, or once a `scroll` has rested where that event is missing, and on `pagehide`), and a page loaded again (a reload, Back from another site) opens where it was left.
  - **Enhanced forms send what the browser would send (finding 51).** A `GET` form and a URL-encoded `POST` sent a file field as the text `[object File]` and a line break as `%0A`; a browser sends the file's name and `%0D%0A`. The router now converts the fields as HTML specifies, and sends `application/x-www-form-urlencoded` without the charset a fetch adds.
  - **A form answered on its own page leaves the visitor at the answer (finding 55).** A `POST` that came back to the same URL (a validation error) scrolled to the top and moved the focus to the heading or the page's `autofocus`, away from the error. The reading position and the focus now stay, unless the answer marks where to look: the first `aria-invalid="true"`, or else an `autofocus` the page did not have before.
  - **A form answered with JSON or a file shows that answer (finding 35).** The router posted the form, saw that the response was not HTML and called `location.assign()` with its URL: a second request, a `GET`, whose response replaced the result (or a method error on a route that only takes `POST`). The answer the router already holds is now shown instead: a response with `Content-Disposition: attachment` is downloaded under its name; JSON, text, CSV, a PDF or a picture opens as the browser shows it; any other type (SVG, XML) is downloaded, because opened from the copy the page holds it would run as a page of the app. The form's request is the only one.
  - **After a redirect, `afterNavigate` and `fyrqo:navigate-end` report where the navigation ended (finding 56).** A link to `/legacy` that redirected to `/records/2` reported `nav.to.pathname === '/legacy'`, so page-view analytics recorded an address the visitor never saw. `nav.to` is now the final URL in both.
- acfc681: The package's page on npm shows the full README (what Fyrqo is, the quick start, routing, stores, deployment, the comparison) instead of four commands and a link that did not resolve there. It is generated from the repository's README, with every link made absolute.
- 8c4475c: A streamed page (`<Suspense>`) without an island no longer sends the island loader. On both runtimes it was sent with the first bytes of every streamed page, about 1 KB compressed, whether or not anything on the page needed it. It is now sent once, right after the first HTML that holds an island: with the shell when the shell has one, or with the first streamed region that brings one.

## 0.8.1

### Patch Changes

- 46821f0: Fixes from an external audit of the client runtime and release tooling:
  
  - An effect that throws no longer stays dirty and blocks later updates; other queued effects still run.
  - `store()`: writes apply in order, a load that finishes after a write no longer overwrites it, and a store switched off drops its stored copy.
  - Client navigation submits `multipart/form-data` forms as multipart (`formenctype` included) and leaves `text/plain` forms to the browser.
  - The PWA worker never caches `no-store` or `private` responses, in precache as well as at runtime.
  - An island removed while its code loads is not hydrated afterwards.
  - Head merging during client navigation keeps the next page's element order and reuses unchanged elements.
  - A page under its own path rules for `Content-Security-Policy` or another document policy is reached by a full page load, so the browser applies its policies. Prefetched pages expire from memory, a `no-store` page is never kept, and posting a form drops them all.
- 67bcb02: Compiler, router and build fixes from the audit:
  
  - The Rust build runs a `catch` handler before the `finally` block, as JavaScript does.
  - A `switch` statement compiles again (it failed every build), tries each case before a `default`, and honours fall-through and `break`.
  - The Rust build passes on the optional arguments of built-ins (`parseInt(s, radix)`, `split(sep, limit)`, `includes`/`indexOf`/`startsWith`/`endsWith` positions, `concat(a, b)`), and an argument it can't pass on is a compile error instead of being dropped.
  - An index route (`/catalog`) wins over a sibling optional or rest route (`/catalog/[...path]`) that would match nothing, on both runtimes.
  - `href()` encodes a slash in a single `[param]` as `%2F`, so the link matches back to the same value; `[...rest]` params keep their slashes.
  - `href()` inlining leaves calls to a local function that shadows the imported `href`.
  - Two routes that would write the same file (`/` and `/index`, a `/404` route and the generated `404.html`, a route and a file in `public/`) stop the static or hybrid build with both names.
  - The Rust build prerenders dynamic pages from their `entries()`, like the TS build.
  - Domain-based locales get their generated `sitemap.xml`.
  - A schema `pattern` the Rust runtime can't compile (lookaround, backreferences, `\p{…}`) stops the build of a portable app; the openapi guide lists the portable syntax.
- f2ab395: Fixes from an external review of the server, data and deployment code, in the TS and Rust runtimes alike:
  
  - Reading an expired SQLite `ctx.kv` key no longer erases a value written for it meanwhile.
  - ISR never stores a page marked `private` or `no-store` (a page's `cache`, or a loader's `ctx.setHeader`). On Rust, regenerated pages keep the request's locale and typed `search`.
  - A page and an endpoint at one URL send `Vary: Accept`, so caches keep the HTML and the JSON apart.
  - Static files: `If-Range` with a weak ETag sends the whole file (a matching `Last-Modified` date still resumes), and `HEAD` ignores `Range`.
  - The AWS Lambda adapter keeps already-encoded (gzip…) bodies intact.
  - The Vercel adapter applies `security`, `headers` and `server.static` to files served from its CDN too.
  - `fyrqo build` refuses an `outDir` that would delete the project, `srcDir` or `publicDir`; the static adapter's `dir` must be inside `outDir`.
  - A realtime client with more than 1 MiB of unsent frames is disconnected (it reconnects) instead of growing the server's memory.
- 320d3a4: Security fixes, the same on the TS and Rust runtimes:
  
  - **Compression cache:** only a shareable copy of a hashed asset is cached compressed: a `GET` answered `200` with an `ETag`, no `Set-Cookie`, and no `no-store` or `private`, keyed by path and `ETag`. Before, any response under `/_fyrqo/` was cached by path alone, so a `POST` to an asset's URL could make later visitors get the app's 404 page as that asset, and one visitor's page could be served to the next.
  - **Channels over SSE:** a POSTed frame needs the session's token (`x-fyrqo-channel-token`), which only the client that opened the stream receives, in its `hello` frame; the public `conn.id` is no longer enough to send frames as another connection. POSTs are taken only for SSE sessions and only when `sse` is among `realtime.transports`. Rust session ids and tokens now come from a CSPRNG (the OS's, or `crypto.getRandomValues` on Workers).
  - **Request URL on Node:** the URL is built from `Host` plus the request's path, so a target like `//evil.example/transfer` is a path on this site and no longer changes the origin the cross-site check compares against. An invalid `Host` gets `400` from the built-in server (Node, Bun) and the Rust server, where `Host` and `X-Forwarded-Host` can no longer change the path that is served.
  - **Redirects:** the trailing-slash redirect's `Location` is a path (`/about?x=1`), no longer a full URL, and leading slashes collapse to one there and in the i18n redirect from the source locale's prefix, so `/en//evil.example` no longer redirects to `//evil.example`.
- 8ad9eae: Fixes from a security review, in the TS and Rust runtimes alike:
  
  - Request bodies: a `"__proto__"` key no longer becomes the prototype of the validated object (`route()` bodies, realtime contracts), so it can't supply values for optional fields. It stays an ordinary key, as in Rust.
  - `{...props}` leaves out `onclick: "…"`-style keys and names no attribute can have, on the server and in the browser, so props from data can't add script or break out of the tag.
  - `revalidatePath('/blog')` now drops a translated page's cached copies in every locale (`/blog`, `/es/blog`, `?lang=es`); with `i18n` it dropped none.
  - Rust: `fmt.date` and `toTime` treat a time zone with a non-ASCII character as an invalid date instead of panicking.
- cc070d6: More fixes from the security review, in the TS and Rust runtimes alike:
  
  - A malformed escape in the path (`/blog/%E0`) is the app's 400 page, as in Rust, not a 500 without the security headers; the last-resort 500 page gets the header rules too.
  - Headers a hook sets with `ctx.setHeader` (a rotated session cookie…) now reach endpoint responses, not only pages.
  - Realtime on Cloudflare: `ctx.locals` with text outside ASCII (`{ user: '李雷' }`) no longer fails the channel with a 500.
  - Rust: `multipart/form-data` bodies are read as forms (text fields), as in TS, so a `route()` with a body schema accepts them.
  - Rust: a Range end past u64 is clamped as in TS (it was a 416), and an `If-Modified-Since` with out-of-range parts no longer overflows.
  - The hosts `revalidatePath` remembers for cache stores without `keys()` are bounded (the latest 256), so clients sending many `Host` values can't grow the server's memory.

## 0.8.0

### Minor Changes

- 8d4790d: `app.isr.serveStale` (default `true`, the behaviour so far): past `revalidate`, `true` serves the cached page at once and renders a fresh one behind it; `false` makes the request wait for a fresh render (still one render for requests arriving together), and `Cache-Control` drops `stale-while-revalidate` so CDNs don't serve an old copy either. Both runtimes.
  
  Fixed: a copy older than `revalidate` + `isr.staleWhileRevalidate` is no longer served from a store that keeps it (the in-memory store, and every store in the Rust runtime): it renders fresh.
- 634d975: `fyrqo` depends on `oxc-parser` alone: a fresh app installs 4 packages instead of 14, and `fyrqo` lists no `peerDependencies` (RFC 0013, amended). The packages of external tools and optional features are your app's own dev dependencies: Fyrqo finds them in your app, and a build that needs one that is missing stops with the command that installs it. Each feature's docs start with that command, the CLI page lists them all, and `fyrqo add images | icons | og | cloudflare | tauri` runs it. `magic-string` is replaced by a small module of Fyrqo's own; compiled output is unchanged.
  
  **Upgrading from 0.7.** Apps using `<Image>`, app icons, og images, Cloudflare or Tauri install those packages themselves:
  
  ```bash
  bun add -d @jsquash/avif @jsquash/jpeg @jsquash/oxipng @jsquash/png @jsquash/resize @jsquash/webp  # <Image> with JPEG, PNG, WebP or AVIF files
  bun add -d @resvg/resvg-wasm                                   # an SVG `icon`
  bun add -d satori @resvg/resvg-wasm @fontsource/inter          # `og` link preview images
  bun add -d wrangler @cloudflare/workers-types                  # the Cloudflare adapter (typed bindings, local dev)
  bun add -d @tauri-apps/api                                     # fyrqo/tauri/client
  ```
  
  No migration command is needed: a build that misses one of them says which command to run. Apps that already installed `satori`, `@fontsource/inter`, `wrangler`, `@cloudflare/workers-types` or `@tauri-apps/api` (0.7's optional peers) keep them; what is new is the codecs and resvg, which 0.7 installed with `fyrqo`. Generated image file names change once (an SVG or GIF is now named by its bytes alone), and `fyrqo migrate one-package` adds `og`'s packages at `latest`.

### Patch Changes

- 817c313: Adapters are named by the path an app imports them from, `fyrqo/adapters/node` or `fyrqo/tauri`, in build messages and errors, not by the `@fyrqo/adapter-*` packages they replaced in 0.7. Code that compares `adapter.name` compares against the new names.
- 23d00e2: `href` imported from `fyrqo/router` (what `fyrqo migrate one-package` writes for `@fyrqo/router`) is inlined and route-checked again, and compiles to Rust: the compiler only knew the old name.

## 0.7.1

### Patch Changes

- f23bd2e: Build-time fixes: the inline locale and preference scripts escape `<`, `>`, U+2028 and U+2029 in config text, so a
  value cannot end the `<script>`; CSP hashes of `head` scripts end a script at `</script >` as browsers
  do; reading `#[derive(Data)]` attributes and og card HTML can no longer take exponential time, and an attribute with
  a `]` inside a string is read.
- f23bd2e: `date()` from `fyrqo/fmt` (TS and Rust) and `buildPath`/`href` run in linear time: a pattern with many unclosed `[`,
  or a `[...rest]` value with a long run of `/`, was quadratic. Output is unchanged.
- f23bd2e: Request validation no longer takes quadratic time on crafted input (ReDoS): a long run of digits in a number query
  param, path param or form field (`000…0x`), or an `s.string().email()` value full of dots, took seconds per request
  at 100 kB. The same values pass and fail as before. `buildUrl` and the OpenAPI path of a route are linear too.
- bd0050b: The service worker's registration script catches a failed registration. Leaving a page before it settled logged an uncaught `InvalidStateError` in Firefox (and failed tests that check for console errors); a missing worker only means no offline copy yet.

## 0.7.0

### Minor Changes

- f5f000e: Translation, phase 1 (RFC 0007). Add `i18n: { locales: ['en', 'es', 'ar'] }` to the config and write plain English: the compiler extracts JSX text, translatable attributes and `head` strings into gettext `.po` catalogs under `locales/` and compiles them into lookups (`fyrqo/i18n`: `t`, `m`, `plural`, `select`, `l`, `locale`, `locales`, `setLocale`). Locales live in the URL (`prefix-except-source`, `prefix`, `domain`, `query` or `none`), detected from the URL, a cookie and `Accept-Language` (never for crawlers), with `ctx.locale` in loaders, actions and endpoints, links, redirects and forms localized, unknown locale prefixes answered 404, `lang`/`dir`, `hreflang` alternates, canonical and `og:locale` in the head, one static page per locale and a sitemap, and per-locale island catalogs preloaded with the page. `setLocale()` switches language in place in one frame (the switch loads on first use). `fyrqo i18n extract|status|check|add|prune` manages the catalogs. `preference()` in `fyrqo/store` adds reader preferences kept in a cookie and rendered by the server before paint. Apps without `i18n` build byte for byte as before. The Rust runtime renders every locale the same as the TS runtime.
- 4f6094b: `fyrqo migrate one-package` moves an app from the `@fyrqo/*` packages to `fyrqo` alone. It rewrites imports such as `@fyrqo/adapter-node` to `fyrqo/adapters/node` in code and tsconfig, removes `@fyrqo/*` from `package.json` and depends on `fyrqo`; then run your install. An old import that has no public path now is reported, not changed. The old packages keep working until you run it: each one's last release re-exports its new path.
- 4f6094b: `fyrqo` installs 13 packages instead of 122 (RFC 0013). Link preview images (`og`) are drawn with `satori` and the Inter font, which are now optional peers: run `fyrqo add og` in an app that uses `og` (`fyrqo migrate one-package` adds them for you), and a build without them says so. `magic-string` 1.x.
- 24a76f5: Fyrqo is one package (RFC 0010). The adapters and the Tauri target are part of `fyrqo` now, under new import paths, and an app needs no other Fyrqo dependency:
  
  | Before | Now |
  | --- | --- |
  | `@fyrqo/adapter-node` (and every other adapter) | `fyrqo/adapters/node` |
  | `@fyrqo/adapter-cloudflare/runtime` | `fyrqo/adapters/cloudflare/runtime` |
  | `@fyrqo/target-tauri`, `@fyrqo/target-tauri/client` | `fyrqo/tauri`, `fyrqo/tauri/client` |
  
  `bunx fyrqo migrate one-package` makes these changes for you (imports, tsconfig and `package.json`).
  
  Every other import (`fyrqo`, `fyrqo/server`, `fyrqo/config`, …) is unchanged. `wrangler`, `@cloudflare/workers-types` and `@tauri-apps/api` are optional peers of `fyrqo`, installed by the apps that deploy there (`fyrqo add cloudflare` does it). The `@fyrqo/*` packages get one last release that re-exports the new paths, and are then deprecated; replace them in your imports and remove them from `package.json`. `fyrqo sync` writes the route, channel and API types for the new paths (`fyrqo/router`, `fyrqo/realtime`, `fyrqo/client`).
  
  `create-fyrqo`: new apps depend on `fyrqo` alone and import their adapter from `fyrqo/adapters/<name>`.

### Patch Changes

- e919d78: The service worker (`pwa.offline`) no longer downloads the whole build on a visitor's first page: at install it fetches the `precache` pages and the build files they load (named in their HTML, then imported statically), and caches other files when a page first uses them. On www.prismora.design that is about 80 files (0.9 MB) instead of 1,486 (10 MB). A cache that fails to answer now falls back to the network instead of failing the request (pages could hang with a module that never loaded), and one missing `precache` page no longer stops the worker from installing. Files a page shows from `public/` (its icon, images, fonts, the manifest) now have a copy offline too.

## 0.6.1

### Patch Changes

- a8cd6da: The default `Permissions-Policy` no longer names `browsing-topics`: browsers removed the Topics API, and Chrome logged a warning for the unknown feature in every page and frame.
- Updated dependencies [a8cd6da]
  - @fyrqo/config@0.6.1
  - @fyrqo/adapter-cloudflare@0.6.1
  - @fyrqo/adapter-rust@0.6.1
  - @fyrqo/data@0.6.1
  - @fyrqo/dom@0.6.1
  - @fyrqo/image@0.6.1
  - @fyrqo/serve@0.6.1
  - @fyrqo/server@0.6.1
  - @fyrqo/router@0.6.1
  - @fyrqo/adapter-bun@0.6.1
  - @fyrqo/realtime@0.6.1
  - @fyrqo/compiler@0.6.1
  - @fyrqo/openapi@0.6.1
  - @fyrqo/api-docs@0.6.1
  - @fyrqo/core@0.6.1
  - @fyrqo/fmt@0.6.1
  - @fyrqo/store@0.6.1

## 0.6.0

### Minor Changes

- 5787166: Responsive images (RFC 0005). `import hero from './hero.jpg'` gives an `ImageSource`, and `<Image src={hero} alt="…" sizes="…" />` from `fyrqo/image` renders a `<picture>` with AVIF and WebP sources and a fallback in the image's own format, `srcset` at `images.widths` (never upscaled) or at `1x`/`2x` for a fixed `width`, `width`/`height` against layout shift, `loading="lazy" decoding="async"` with `sizes="auto, …"`, and `fetchpriority="high"` on the first large image of each page (or the one marked `priority`). The build encodes with the Squoosh codecs (jSquash, WebAssembly, build time only) in a worker pool (`images.jobs`), caches by content in `.fyrqo/cache/images` and serves the files as immutable under `/_fyrqo/img/`; `fyrqo dev` encodes on demand. Files under `public/` listed in `images.public` are looked up by path, and other strings can go through a runtime loader (`'vercel'`, `'netlify'` or a URL template; the Vercel adapter writes the matching `images` config). The Rust runtime renders the same markup byte for byte. Image imports are now `ImageSource` objects (they were file URLs).
- 288d6b7: Link preview images: `og: true` draws a 1200 × 630 PNG for every prerendered page from its title and description (the built-in card or your `src/og.tsx`), and adds the `og:` and `twitter:` tags (RFC 0008).

### Patch Changes

- Updated dependencies [5787166]
- Updated dependencies [288d6b7]
  - @fyrqo/image@0.6.0
  - @fyrqo/compiler@0.6.0
  - @fyrqo/config@0.6.0
  - @fyrqo/core@0.6.0
  - @fyrqo/server@0.6.0
  - @fyrqo/dom@0.6.0
  - @fyrqo/adapter-cloudflare@0.6.0
  - @fyrqo/adapter-rust@0.6.0
  - @fyrqo/data@0.6.0
  - @fyrqo/serve@0.6.0
  - @fyrqo/router@0.6.0
  - @fyrqo/store@0.6.0
  - @fyrqo/realtime@0.6.0
  - @fyrqo/adapter-bun@0.6.0
  - @fyrqo/openapi@0.6.0
  - @fyrqo/api-docs@0.6.0
  - @fyrqo/fmt@0.6.0

## 0.5.0

### Minor Changes

- 2929509: Rust: `#[derive(fyrqo::Data)]` gives a type its exact TypeScript type and JSON Schema from serde's attributes (renames, tagged, adjacent and untagged enums, `skip`, `default`, `flatten`), so `rust:` imports return exact types in `rust.d.ts`. `fyrqo sync` writes `.fyrqo/rust/routes.rs` for apps with a crate: `fyrqo::routes!()` gives one type per route id with a params struct and `href`, and `AppBuilder::page_loader`, `page_action` and `endpoint` register handlers by route type. The Rust runtime supports `ctx.search`, `props.search` and `href()` with the same output as the TS runtime.
- 2929509: Typed routes (RFC 0004). `fyrqo sync`, `dev` and `build` write `.fyrqo/types/routes.d.ts`, and types take a route id: `PageProps<'/blog/[slug]'>` reads `data` from the page's loader and `form` from its action, `RequestContext<'/blog/[slug]'>` and `LayoutProps<'/blog'>` type `params`. The compiler fails the build when an id doesn't match its file (`routes.checkIds`). `href('/blog/[slug]', { slug }, { search, hash })` from `fyrqo` and `fyrqo/navigation` builds type-checked links, inlined when its arguments are literals. A page or endpoint can `export const search = s.object(…)` to get a parsed, defaulted and typed `ctx.search` / `props.search`; invalid values fall back to their defaults, or answer 400 with `routes.invalidSearch: '400'`. The API client (`createClient`) takes route ids typed from endpoint handlers (`json()` is now typed), and `connect('chat')` is typed from `src/channels`. `fyrqo migrate typed-routes` rewrites generic `PageProps<T>` uses; the generic forms keep working. The starter uses route ids.

### Patch Changes

- Updated dependencies [2929509]
  - @fyrqo/router@0.5.0
  - @fyrqo/compiler@0.5.0
  - @fyrqo/config@0.5.0
  - @fyrqo/server@0.5.0
  - @fyrqo/openapi@0.5.0
  - @fyrqo/realtime@0.5.0
  - @fyrqo/dom@0.5.0
  - @fyrqo/adapter-cloudflare@0.5.0
  - @fyrqo/adapter-rust@0.5.0
  - @fyrqo/data@0.5.0
  - @fyrqo/serve@0.5.0
  - @fyrqo/adapter-bun@0.5.0
  - @fyrqo/api-docs@0.5.0
  - @fyrqo/core@0.5.0
  - @fyrqo/fmt@0.5.0
  - @fyrqo/store@0.5.0

## 0.4.0

### Minor Changes

- 9b8f2b0: `fyrqo add cloudflare` installs the Cloudflare adapter with wrangler and the Workers types, writes a `wrangler.jsonc` (or lists the keys to remove from an existing config) and sets the adapter in `fyrqo.config.ts`. `bun create fyrqo --adapter cloudflare` starts a new Workers app. The new Cloudflare guide covers setup, bindings, dev, `src/worker.ts`, channels, storage, Rust, environments and migration.
- 9b8f2b0: Channels on Cloudflare Workers run on Durable Objects, one per room, with WebSocket hibernation: the build adds the `FYRQO_CHANNELS` binding and the `FyrqoChannels` class (declared with `exports`, or a migration when the app uses `migrations`). New client option `connect(name, { room })` joins a room on connect, on every host. `cloudflareAdapter({ realtime: 'isolate' })` keeps the previous behaviour.
- 9b8f2b0: `fyrqo dev` on Cloudflare runs `src/worker.ts` in a local Worker under `wrangler dev` (it needs Node.js on `PATH`): Durable Objects and Workflows answer your loaders, queue messages reach `queue`, and `POST /_fyrqo/dev/scheduled?cron=…` runs `scheduled`.
- 9b8f2b0: Cloudflare bindings are typed and work in dev (RFC 0003):
  
  - `fyrqo sync` (and `fyrqo dev`) run `wrangler types` on your `wrangler.jsonc` and write `.fyrqo/types/cloudflare.d.ts`, so `ctx.platform.env.DB` is a `D1Database` in loaders, actions, endpoints, hooks and channels, with the binding types imported from `@cloudflare/workers-types` (no runtime globals next to the DOM lib). Without wrangler, `platform.env` is a plain record and one line says what to install. `wrangler` and `@cloudflare/workers-types` are optional peer dependencies.
  - `fyrqo dev` gives loaders real local bindings (KV, D1, R2, queues, vars, `.dev.vars` secrets) through Wrangler's `getPlatformProxy()`, kept across rebuilds, restarted when `wrangler.jsonc` changes, and stopped on exit. Data is kept in `.wrangler/state`, shared with `wrangler dev` (`dev.persist` to change it).
  - Adapters can provide `types` and `devPlatform` hooks.
- 9b8f2b0: Cloudflare: an optional `src/worker.ts` adds queue, cron, email and tail handlers and Durable Object, Workflow and entrypoint classes to the Worker next to Fyrqo's `fetch`. The build checks them against `wrangler.jsonc` (Durable Object classes, `triggers.crons`, queue consumers), typegen types Durable Object stubs from the real classes, and islands can't import the file. New `fyrqo/cloudflare` entry point: `platformContext(env, ctx)` gives that code the same `ctx.kv` and `ctx.db` loaders get.
- 9b8f2b0: Cloudflare: the app's own `wrangler.jsonc` drives the deploy (RFC 0003):
  
  - Workers with static assets are the default. `fyrqo build` writes `dist/cloudflare/wrangler.json` (your config, plus `main`, `assets` and the compatibility settings Fyrqo's output needs), `worker/` and `assets/`, and a `.wrangler/deploy/config.json`, so `wrangler deploy` and `wrangler dev` work from the project root with no flags. `cloudflareAdapter({ target: 'pages' })` keeps the Pages layout.
  - An older `compatibility_date` is raised to the date Fyrqo is tested at, with a build note; `nodejs_compat` is added to your flags. Setting `main` or `assets.directory` yourself is a build error.
  - `fyrqo build --cf-env staging` (or `CLOUDFLARE_ENV`, or the `env` option) flattens one Wrangler environment with Wrangler's inheritance rules.
  - New options: `target`, `config`, `env`, `runWorkerFirst` (`false` by default: static files first; `'routes'` runs the Worker first for every route). The Cloudflare defaults live in `@fyrqo/config/defaults`, and the Rust Worker's `worker` crate version comes from there too.
- 9b8f2b0: `ctx.files`: a file store next to `ctx.kv` and `ctx.db`, on R2 (`data.files: { driver: 'r2', binding }`) or a folder (`driver: 'fs'`). ISR pages can live in Workers KV, shared by every isolate: `app.isr.store: { driver: 'cloudflare-kv', binding }`. `CacheStore.set` receives an optional `{ ttl }`.
- 9b8f2b0: `ctx.platform` is typed: it is the new `Platform` interface (exported by `fyrqo` and `fyrqo/server`), empty until an adapter's generated declarations fill it in. Casts written for `unknown` keep compiling. Channel handlers get it too, as `conn.platform`.
- 9b8f2b0: Rust on Cloudflare: `fyrqo sync` writes typed bindings to `.fyrqo/rust/bindings.rs` (include them with `fyrqo_worker::bindings!();`), `ctx.platform.cloudflare()` gives the `worker::Env` (`fyrqo_worker::CloudflarePlatform`), and a `#[fyrqo::export]` function may take `ctx: &fyrqo::Ctx` first to reach the platform (hidden from its TypeScript signature).
- 9b8f2b0: Portable Cloudflare bindings: compiled-to-Rust code may use `ctx.platform.env` vars and secrets and the common KV, D1, R2 and queue calls (other bindings are build errors that say what to do). `ctx.files` works on the Rust runtime (R2 on Workers, a folder on the Rust server), `isr.store: cloudflare-kv` too, and stored files gain `text()` and `json()`.
- 9b8f2b0: Rust on Cloudflare: `#[fyrqo::scheduled]`, `#[fyrqo::queue("name")]` and `#[worker::durable_object]` in the server crate become the Worker's cron and queue handlers and exported classes, `src/worker.ts` is bundled next to the Wasm, and channels run on Durable Objects (WebSocket included) as on the TS runtime.

### Patch Changes

- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
- Updated dependencies [9b8f2b0]
  - @fyrqo/adapter-cloudflare@0.4.0
  - @fyrqo/realtime@0.4.0
  - @fyrqo/server@0.4.0
  - @fyrqo/config@0.4.0
  - @fyrqo/data@0.4.0
  - @fyrqo/router@0.4.0
  - @fyrqo/compiler@0.4.0
  - @fyrqo/adapter-rust@0.4.0
  - @fyrqo/dom@0.4.0
  - @fyrqo/serve@0.4.0
  - @fyrqo/openapi@0.4.0
  - @fyrqo/adapter-bun@0.4.0
  - @fyrqo/api-docs@0.4.0
  - @fyrqo/core@0.4.0
  - @fyrqo/fmt@0.4.0
  - @fyrqo/store@0.4.0

## 0.3.1

### Patch Changes

- d287d7d: Islands hydrate: they adopt the HTML the server sent instead of rendering it again, so entrance animations
  (`@starting-style`, CSS animations) play once, images and custom elements inside are kept, and focus, scroll and
  selection survive. The server marks dynamic children inside islands with `<!--[-->…<!--]-->` (both runtimes); an
  island whose HTML doesn't match is rendered from scratch, with a warning in `fyrqo dev`. Islands also always
  hydrate within a bounded time: idle waits have a timer, and a `client:visible` island whose content has no box
  (`display: none`) no longer waits forever. RFC 0006.
- Updated dependencies [d287d7d]
  - @fyrqo/dom@0.3.1
  - @fyrqo/server@0.3.1
  - @fyrqo/compiler@0.3.1
  - @fyrqo/config@0.3.1
  - @fyrqo/adapter-rust@0.3.1
  - @fyrqo/serve@0.3.1
  - @fyrqo/adapter-bun@0.3.1
  - @fyrqo/realtime@0.3.1
  - @fyrqo/api-docs@0.3.1
  - @fyrqo/core@0.3.1
  - @fyrqo/data@0.3.1
  - @fyrqo/fmt@0.3.1
  - @fyrqo/openapi@0.3.1
  - @fyrqo/router@0.3.1
  - @fyrqo/store@0.3.1

## 0.3.0

### Minor Changes

- 71c7e5d: App icons and PWA from the config (RFC 0002):
  
  - `icon`: one SVG (or a PNG of at least 512×512) gives `favicon.ico`, an SVG favicon, the Apple touch icon, manifest icons (plain and maskable), and Tauri's desktop and mobile icons. Their tags are added to every page, unless `app.head` has its own. Cached between builds.
  - `pwa`: a web app manifest from the config (any member can be passed through), and by default a service worker: build files cached for good, pages network-first with the last copy offline, an optional `fallback` page, a new cache per build. Registered by one inline script that the CSP hashes. No worker in dev.
  - `fyrqo tauri init` and Tauri builds write the icons when `icon` is set, instead of a placeholder.

### Patch Changes

- Updated dependencies [71c7e5d]
  - @fyrqo/config@0.3.0
  - @fyrqo/adapter-rust@0.3.0
  - @fyrqo/dom@0.3.0
  - @fyrqo/serve@0.3.0
  - @fyrqo/server@0.3.0
  - @fyrqo/adapter-bun@0.3.0
  - @fyrqo/realtime@0.3.0
  - @fyrqo/api-docs@0.3.0
  - @fyrqo/compiler@0.3.0
  - @fyrqo/core@0.3.0
  - @fyrqo/data@0.3.0
  - @fyrqo/fmt@0.3.0
  - @fyrqo/openapi@0.3.0
  - @fyrqo/router@0.3.0
  - @fyrqo/store@0.3.0

## 0.2.0

### Minor Changes

- 8a659ca: Response headers and security from the config, the same on every host and both runtimes (RFC 0001):
  
  - `headers`: rules by path (`{ '/*': { 'X-Robots-Tag': 'noindex' } }`, `null` removes) for pages, endpoints and files, and in `_headers` on static hosts.
  - `security`: `X-Content-Type-Options` and `Referrer-Policy` (on by default, as before), and, when asked for, `Strict-Transport-Security`, `X-Frame-Options`, `Cross-Origin-Opener-Policy`, `Permissions-Policy` and a Content Security Policy with the hashes of every inline script Fyrqo writes, computed at build time, so it works for prerendered, rendered, streamed and cached pages alike.
  - Streamed regions end with `<fyrqo-swap>` instead of an inline script each, so a page's inline scripts are the same on every request.
  - Removed: `noTransform` (it also stopped Cloudflare's compression). Write `{ '/*': { 'Cache-Control': '…, no-transform' } }` if you need the header.

### Patch Changes

- Updated dependencies [8a659ca]
  - @fyrqo/config@0.2.0
  - @fyrqo/server@0.2.0
  - @fyrqo/serve@0.2.0
  - @fyrqo/dom@0.2.0
  - @fyrqo/adapter-rust@0.2.0
  - @fyrqo/adapter-bun@0.2.0
  - @fyrqo/realtime@0.2.0
  - @fyrqo/data@0.2.0
  - @fyrqo/router@0.2.0
  - @fyrqo/compiler@0.2.0
  - @fyrqo/openapi@0.2.0
  - @fyrqo/api-docs@0.2.0
  - @fyrqo/core@0.2.0
  - @fyrqo/fmt@0.2.0
  - @fyrqo/store@0.2.0

## 0.1.7

### Patch Changes

- @fyrqo/adapter-bun@0.1.7
  - @fyrqo/adapter-rust@0.1.7
  - @fyrqo/api-docs@0.1.7
  - @fyrqo/compiler@0.1.7
  - @fyrqo/config@0.1.7
  - @fyrqo/core@0.1.7
  - @fyrqo/data@0.1.7
  - @fyrqo/dom@0.1.7
  - @fyrqo/fmt@0.1.7
  - @fyrqo/openapi@0.1.7
  - @fyrqo/realtime@0.1.7
  - @fyrqo/router@0.1.7
  - @fyrqo/serve@0.1.7
  - @fyrqo/server@0.1.7
  - @fyrqo/store@0.1.7

## 0.1.6

### Patch Changes

- @fyrqo/adapter-bun@0.1.6
  - @fyrqo/adapter-rust@0.1.6
  - @fyrqo/api-docs@0.1.6
  - @fyrqo/compiler@0.1.6
  - @fyrqo/config@0.1.6
  - @fyrqo/core@0.1.6
  - @fyrqo/data@0.1.6
  - @fyrqo/dom@0.1.6
  - @fyrqo/fmt@0.1.6
  - @fyrqo/openapi@0.1.6
  - @fyrqo/realtime@0.1.6
  - @fyrqo/router@0.1.6
  - @fyrqo/serve@0.1.6
  - @fyrqo/server@0.1.6
  - @fyrqo/store@0.1.6

## 0.1.5

### Patch Changes

- Updated dependencies [754de3e]
- Updated dependencies [d40d334]
  - @fyrqo/dom@0.1.5
  - @fyrqo/server@0.1.5
  - @fyrqo/adapter-bun@0.1.5
  - @fyrqo/adapter-rust@0.1.5
  - @fyrqo/api-docs@0.1.5
  - @fyrqo/compiler@0.1.5
  - @fyrqo/config@0.1.5
  - @fyrqo/core@0.1.5
  - @fyrqo/data@0.1.5
  - @fyrqo/fmt@0.1.5
  - @fyrqo/openapi@0.1.5
  - @fyrqo/realtime@0.1.5
  - @fyrqo/router@0.1.5
  - @fyrqo/serve@0.1.5
  - @fyrqo/store@0.1.5

## 0.1.4

### Patch Changes

- Updated dependencies [c8d9233]
  - @fyrqo/dom@0.1.4
  - @fyrqo/adapter-bun@0.1.4
  - @fyrqo/adapter-rust@0.1.4
  - @fyrqo/api-docs@0.1.4
  - @fyrqo/compiler@0.1.4
  - @fyrqo/config@0.1.4
  - @fyrqo/core@0.1.4
  - @fyrqo/data@0.1.4
  - @fyrqo/fmt@0.1.4
  - @fyrqo/openapi@0.1.4
  - @fyrqo/realtime@0.1.4
  - @fyrqo/router@0.1.4
  - @fyrqo/serve@0.1.4
  - @fyrqo/server@0.1.4
  - @fyrqo/store@0.1.4

## 0.1.3

### Patch Changes

- Updated dependencies [8a1cb78]
- Updated dependencies [8a1cb78]
- Updated dependencies [8a1cb78]
- Updated dependencies [8a1cb78]
- Updated dependencies [8a1cb78]
- Updated dependencies [8a1cb78]
  - @fyrqo/dom@0.1.3
  - @fyrqo/server@0.1.3
  - @fyrqo/core@0.1.3
  - @fyrqo/compiler@0.1.3
  - @fyrqo/router@0.1.3
  - @fyrqo/store@0.1.3
  - @fyrqo/openapi@0.1.3
  - @fyrqo/realtime@0.1.3
  - @fyrqo/adapter-bun@0.1.3
  - @fyrqo/adapter-rust@0.1.3
  - @fyrqo/api-docs@0.1.3
  - @fyrqo/config@0.1.3
  - @fyrqo/data@0.1.3
  - @fyrqo/fmt@0.1.3
  - @fyrqo/serve@0.1.3

## 0.1.2

### Patch Changes

- f4442ff: TSX accepts any attribute on custom elements (`<pm-button variant="soft">`), and `fyrqo dev`, `fyrqo build` and `fyrqo sync` write `.fyrqo/types/assets.d.ts`, so `import './app.css'` type-checks with TypeScript 6.
- Updated dependencies [f4442ff]
  - @fyrqo/core@0.1.2
  - @fyrqo/dom@0.1.2
  - @fyrqo/router@0.1.2
  - @fyrqo/server@0.1.2
  - @fyrqo/store@0.1.2
  - @fyrqo/compiler@0.1.2
  - @fyrqo/openapi@0.1.2
  - @fyrqo/realtime@0.1.2
  - @fyrqo/adapter-bun@0.1.2
  - @fyrqo/adapter-rust@0.1.2
  - @fyrqo/api-docs@0.1.2
  - @fyrqo/config@0.1.2
  - @fyrqo/data@0.1.2
  - @fyrqo/fmt@0.1.2
  - @fyrqo/serve@0.1.2

## 0.1.1

### Patch Changes

- Updated dependencies [87cca62]
  - @fyrqo/serve@0.1.1
  - @fyrqo/fmt@0.1.1
  - @fyrqo/data@0.1.1
  - @fyrqo/openapi@0.1.1
  - @fyrqo/api-docs@0.1.1
  - @fyrqo/realtime@0.1.1
  - @fyrqo/adapter-rust@0.1.1
  - @fyrqo/adapter-bun@0.1.1
  - @fyrqo/router@0.1.1
  - @fyrqo/server@0.1.1
  - @fyrqo/compiler@0.1.1
  - @fyrqo/dom@0.1.1
  - @fyrqo/config@0.1.1
  - @fyrqo/core@0.1.1
  - @fyrqo/store@0.1.1

## 0.1.0

### Minor Changes

- First public release: compiled signals with inferred islands, file routing with loaders, actions and endpoints, streaming SSR, prerender and ISR, client-only pages, optional client navigation, global stores with optional persistence, middleware, and adapters for Bun, Node, Deno, Cloudflare, Vercel, Netlify, AWS Lambda and static hosting.

### Patch Changes

- Updated dependencies
  - @fyrqo/adapter-bun@0.1.0
  - @fyrqo/compiler@0.1.0
  - @fyrqo/core@0.1.0
  - @fyrqo/dom@0.1.0
  - @fyrqo/router@0.1.0
  - @fyrqo/server@0.1.0
  - @fyrqo/store@0.1.0
