/**
 * Fyrqo's own client bundles, measured as shipped (minified, brotli), with their budgets.
 * One measurement for everyone: the repo's size check (CI fails over budget) and the website's
 * numbers both call this, resolving the areas by name (`#core`), so it works from the repo and from npm.
 *
 *   runtime:     everything #core + #dom export (re-exported, so nothing is shaken)
 *   loader:      the island loader inlined into pages that have islands
 *   loader-router: the same in an app with the client router
 *   store:       defineStore/useStore with persistence + sync, on top of the runtime (core excluded)
 *   store-full:  every #store export (drivers, persisted, searchParam, resource)
 *   router:      the opt-in client router (navigation: 'client'); core excluded
 *   router-split: the same with `css.split` (it waits for each page's own stylesheets); core excluded
 *   stream-swap: the inline script streamed pages start with
 *   image:       `<Image>` in an island (fyrqo/image), compiled for the browser; core and dom excluded
 *   i18n:        the fyrqo/i18n runtime of a translated app (lookups, links, locale); core excluded
 *   i18n-switch: what `setLocale()` loads on first use (the in-place swap); core and dom's morph excluded
 *   preference:  `preference()` from fyrqo/store; core excluded
 *   client:      `createClient` from fyrqo/client, as an island calling the API loads it
 *   client-data: createDataClient, including multipart uploads, cursor pages and JSON events
 *   client-retry: `createClient` with `backoff()`, the retry policy only apps that retry load
 *   client-auth: `createClient` with `credentials()`, what only apps whose calls carry credentials load
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliCompressSync, gzipSync } from 'node:zlib'
import { BROWSER_DEFINE, builtInEnv, fyrqoPlugin } from '#compiler'
import { resolveI18n } from './config.ts'
import { runtimeConfig } from './i18n/index.ts'

/** Brotli bytes each bundle may weigh. */
export const BUDGETS = {
  // 3.1 KB since custom elements take objects as properties (0.1.3); 3.6 KB since islands hydrate
  // (adopt the server HTML) instead of rendering again (0.3.1): +0.5 KB.
  // The control-flow components follow their data (2026-12-12, GPT audit): 3,682 B before.
  // 3.6 KB until `<Show>` rendered its function again for another truthy value (finding 73): +11 B,
  // 3,693 B.
  // 3.61 KB until `<For>` matched rows by `key` and passed the item and the current position as
  // accessors (finding 74, RFC 0016 part 3): +85 B, 3,778 B.
  // 3.69 KB until `reset()` of an `<ErrorBoundary>` recovered a failure of the first render
  // (finding 75): +24 B, 3,802 B.
  // 3.72 KB until `<Await>` rendered again only for its current value (finding 76): +30 B, 3,832 B.
  // 3.75 KB until templates were made through the `fyrqo` Trusted Types policy and signals and computeds took an
  // `equals` comparison (RFC 0018, RFC 0016): +172 B, 3,832 → 4,004 B.
  // 3.92 KB until the style-key helper became one shared copy (config/text.ts `cssProperty`, also the server's):
  // the same minified bytes (11,131 B), placed elsewhere in the bundle, compress 12 B worse (4,004 → 4,016 B).
  // 3.93 KB until stores on the server (RFC 0016): `currentScope` finds a request's scope after an `await`
  // (`setScopeLookup`, set by the server runtime): +35 B, 4,022 → 4,057 B.
  // Recover failed computations, bound reactive cycles and preserve pre-hydration input and selection.
  // 4.6 KB until a handler in a spread waited at the document like one that stands alone, which takes the compiler's
  // rule for those events into the browser: +96 B, 4,707 → 4,803 B. And until an island that starts kept what the
  // server and the visitor put there (RFC 0006 as amended): its children by marks of their own, the texts and
  // attributes of the branch it wants, one value in a translated page, and typed or restored fields with the state
  // told. Most of it loads only where it is needed, as named exports of their own: comparing branches (about 440 B),
  // fields (320 B), children (210 B). Every island has about 100 B more.
  // 5.8 KB until an island took all of its children away with it, also those that came after it started, and handed
  // them to a page change: +50 B, 5,938 → 5,988 B, of which about 30 load only with an island that has children.
  // 5.85 KB until a list moved the fewest rows, with `moveBefore()` where the browser has it, and a spread followed the
  // signals that it reads, with their names: +530 B, 5,985 → 6,515 B. An island without either loads 25 B more, one
  // with a `<For>` 210 B, one with a spread 120 B, and one whose spread reads a signal 415 B. Asking a computed's
  // sources again when one of them wrote a signal, and telling two drawings with one title apart: +17 B, 6,532 B.
  // 6.38 KB until the data of a custom element had one place: +8 B, 6,532 → 6,540 B.
  // 6.39 KB until a choice in a `<select>` could be taken back (72 B), a row that moves in Safari kept the focus (36 B),
  // two computeds that never agree ended with an error (12 B), the rows that stay were found at once in a long list
  // (10 B) and a new text beside a drawing was seen as an island starts (14 B): +133 B, 6,540 → 6,673 B.
  // 6.52 KB until an island that starts parsed only the templates it shows, and no icon that is there already:
  // +46 B, 6,673 → 6,719 B.
  // 6.57 KB until an `ErrorBoundary` took the errors of expressions that stand beside another child: +55 B,
  // 6,692 → 6,747 B.
  // 6.59 KB until a component was made once wherever it stands, and what changes in it followed apart from the place
  // around it: +103 B, 6,747 → 6,850 B.
  runtime: 6.7 * 1024,
  // Preserve native editing, links and keyboard focus while an island loads.
  // 1.03 KB until an early click reached only the element that was pressed, whatever mounting put in its place, and
  // custom elements could be used before their island was ready: +449 B, 1,055 → 1,504 B.
  // 1.47 KB until it kept what it knows of an island on the element, not in a map: -10 B, 1,505 → 1,495 B.
  // 1.46 KB until a press that waits for its code showed it (`aria-busy`), and one whose code does not come was given
  // to the browser, which sends the form (the busy mark 15 B, the time limit 11 B, which forms the browser can send
  // 20 B, the replay without an island 50 B): +97 B, 1,492 → 1,589 B. A form that nobody sends is a lost visitor.
  // 1.56 KB until such a form was sent once, with the button that was pressed, and never by the browser when only a
  // script is to send it: +38 B, 1,591 → 1,629 B.
  // 1.6 KB until the start of each island was a task of its own, apart from its code: +27 B, 1,629 → 1,656 B.
  // 1.62 KB until a press during an animated page change reached what is under it (`dom/press.ts`; the browser gives it to the root
  // element, and nothing happened): +0.2 KB, also in the two below.
  loader: 1.82 * 1024,
  // It notes the markup and the shadow root of the custom elements before an island defines them, for the router
  // (50 B), and what is the page's before an island adds to it (40 B): +90 B.
  'loader-router': 1.91 * 1024,
  // RFC 0032. Only sites that opt in ship state reporting.
  'loader-lifecycle': 1.88 * 1024,
  // 1.75 KB until other tabs' changes were checked against the store's version (finding 63 of the audit of
  // 2026-12-12, +15 B), only switching saving off removed the saved copy (finding 71, +22 B) and a storage
  // driver's failures were reported (finding 72, +10 B).
  // 1.76 KB until config/defaults.ts gained the server's metrics and readiness defaults: no store code changed, the
  // minifier names the same identifiers differently with more exports in the graph, +9 B (1,797 → 1,806 B).
  // 1.77 KB until stores reconciled what arrives from outside (RFC 0016: the server's snapshot, the saved copy,
  // other tabs), so equal data updates nothing: +419 B, 1,806 → 2,225 B, measured as shipped (the production
  // `define`, which drops development warnings).
  // 2.18 KB until a store field could be a `reactive` object, saved and restored whole (RFC 0016); the store finds
  // its field through a small shared module, without loading `reactive`: +36 B, 2,225 → 2,261 B.
  // 2.21 KB until the server's state and saved copies used the serialized form (RFC 0016), which keeps dates,
  // maps, sets, `undefined` and shared references that JSON loses, and reports a field it can't keep instead of
  // dropping it: its reader (every handoff) and writer (every saved copy), +1,128 B, 2,261 → 3,389 B.
  // 3.31 KB until the store lifecycle (RFC 0016): a baseline with `$revert`, `$commit`, `$dirty` (compared all the
  // way down), `$changes` and `$isDirty`; `$reset` by field; `$subscribe`; keyed instances and `$dispose`; `schema`
  // on what arrives; `persist.maxAge`; and the unsaved-changes guard. History and `select` are loaded only by apps
  // that import them: +1,070 B, 3,389 → 4,459 B. 4.36 KB until who may change a store (RFC 0016): `routes` (the
  // instance ends when client navigation leaves them, with its saved copy), `provideStore`'s instances found by
  // `useStore`, `readonly`; and one registry lookup for the page, the request and providers: +210 B, 4,459 → 4,669 B.
  // 4.56 KB until stores on the server (RFC 0016): `scope` (request, session, app, browser), `handoff`, `$queue`,
  // and saving a `session` store into the request's session: +343 B, 4,669 → 5,012 B.
  // 4.9 KB until the browser's state before the paint (RFC 0014): `persist.reflect` (keeps `<html>` in step),
  // `persist.source` (the server's snapshot or the saved copy), `bootValue`, and the saved copy's reader shared
  // with before-paint scripts: +243 B, 5,012 → 5,255 B.
  // 5.14 KB until one path rule for every option (RFC 0028 §7): a store's `routes` match a base path and what is
  // under it, `*` segments and globs, as headers and route lists do on both runtimes: +134 B, 5,263 → 5,397 B.
  // 5.28 KB until `sync` stores across server instances (RFC 0016): the server's hook point in `create`, which the
  // browser skips but carries: +30 B brotli, 5.25 → 5.28 KB measured. Moving the session copy behind the same hook
  // would take more out than this adds (followups).
  // 5.31 KB until listening and TLS (RFC 0031): the same code, but the minifier names two helpers the other way round
  // (`I`/`C`), and brotli finds 40 B less to share: 5.28 KB on main, 5.32 KB here, byte for byte the same length.
  // Order writes and recover interrupted storage without crossing request boundaries.
  // 5.57 KB until what arrives from outside was told apart from an edit, a page kept for Back read its copy again, a
  // slow storage got the newest state only, and `$commit` took what was saved: +152 B, 5,683 → 5,835 B.
  // 5.7 KB until a store in use took what the server changed when the next page came, in the fields that the visitor
  // had not changed and as `persist.source` says, and a page that is made for every visitor emptied no store (about
  // 50 B): +241 B, 5,789 → 6,030 B.
  // 5.89 KB until the shared keys had one more, for extensions. It is not in this code, but the minifier gives two of its
  // functions each other's name: +6 B, 6,031 → 6,037 B, of the same length before compression.
  store: 5.9 * 1024,
  // 2 KB until `preference()` (RFC 0007): +0.55 KB, which only apps that declare one load. 2.6 KB
  // until two tabs' edits were merged field by field and an edit made during an async read was kept
  // (audit, 0.8.1): +0.1 KB, all of it in `store`, which stays inside its own budget. 2.7 KB until
  // `searchParam()` followed client navigation (audit of 2026-12-12, finding 61, +21 B). 2.71 KB until
  // resources under one `cacheKey` shared which fetch may set their data (finding 62, +48 B). 2.76 KB until
  // other tabs' changes were taken only from the store's own version (finding 63, +13 B). 2.77 KB until
  // only switching saving off removed the saved copy (finding 71, +16 B). 2.79 KB until a storage driver's
  // failures were reported and a failed read was never written over (finding 72, +18 B).
  // 2.8 KB until `shallow` and `deep` comparisons for `equals` (RFC 0016), which only apps that import them load:
  // +271 B, 2,866 → 3,137 B.
  // 3.07 KB until `reconcile` (RFC 0016), applied to stores and resource results: +378 B, 3,137 → 3,515 B.
  // 3.44 KB until `resource` took a source, aborts, a shared cache bounded by `gcTime` and `maxEntries`,
  // `staleTime`, `keepPrevious`, retries, refetching on focus, reconnect and an interval, `status` and
  // `updatedAt`, with `invalidate` and `mutation` (optimistic updates, each undone on its own; RFC 0016). Only
  // apps that import them load them: +1,761 B, 3,515 → 5,276 B.
  // 5.16 KB until drafts (`draft`), `reactive` with `set` and `toRaw`, `linked`, and `setIn`, `merge`, `upsert`,
  // `remove` and `move` (RFC 0016), each loaded only by the apps that import it: +2,855 B, 5,276 → 8,131 B.
  // 7.95 KB until the serialized form (see `store`): +1,054 B, 8,131 → 9,185 B. 8.97 KB until config/defaults.ts
  // gained the validation rules both runtimes share: no store code changed and the minified size is the same
  // (26,807 B), but the minifier names things differently, which compresses 22 B worse: 9,185 → 9,207 B (budget 9 KB).
  // 9 KB until the store lifecycle (see `store`), with `history()` and `select`: +1,225 B, 9,207 → 10,432 B.
  // 10.19 KB until who may change a store (see `store`): +298 B, 10,432 → 10,730 B.
  // 10.48 KB until stores on the server (see `store`): +292 B, 10,732 → 11,024 B.
  // 10.77 KB until the browser's state before the paint (see `store`): +325 B, 11,024 → 11,349 B.
  // 11.09 KB until one path rule for every option (see `store`): +81 B, 11,356 → 11,437 B.
  // 11.17 KB until the defaults gained the server's route and timing headers: no store code changed and the minified
  // size is the same (33,009 B), but the minifier swaps two names, which compresses 29 B worse: 11,413 → 11,442 B.
  // 11.18 KB until the defaults gained `server.fetch`'s limits (RFC 0025): again no store code changed and the
  // minified size is the same, but the names the minifier picks compress about 30 B worse.
  // 11.2 KB until the defaults gained the CPU profile's bounds (RFC 0029): no store code changed and the minified size
  // is the same (33,009 B), but the minifier names things differently, which compresses 68 B worse: 11,407 → 11,475 B.
  // 11.21 KB until route rules' `**` (any number of segments) in path patterns (RFC 0019 §7): `pathMatches`, which
  // a store's `routes` option bundles, matches it: +40 B, 11.18 → 11.22 KB over main's code.
  // Validate hydrated values, isolate request state and track changes to collections.
  // 11.49 KB until `reactive` state had objects of its own: what is put in is copied, a row that is put back stays the
  // same row, a refused optimistic update takes back what it wrote, and a `Map` or `Set` tells all its readers. Only
  // apps that import `reactive` load it: +2,115 B, 11,758 → 13,873 B.
  // 13.55 KB until saved state survived Back, other tabs and slow storage (see `store`), an undo step held only the
  // fields it changed, and a `cacheKey` had an entry for each value of the source: +313 B, 13,837 → 14,150 B.
  // 13.82 KB until a page change brought new data (see `store`), also the `initial` of a resource in use: +316 B,
  // 14,155 → 14,471 B.
  // 14.14 KB until a write that worked was never applied again over the server's answer, and one that was refused
  // fetched again what it could not take back: +190 B, 14,454 → 14,644 B, for apps that import `mutation`.
  // 14.31 KB until `draft` took the maps and sets that a recipe makes or moves: +54 B, 14,644 → 14,698 B, for apps
  // that import it.
  // 14.36 KB until the copies of a `cacheKey` were for the build that saved them, and had a bound in the storage:
  // +122 B, 14,698 → 14,820 B, for apps that import `resource`. 14.48 KB until the effects of a request's stores ended
  // with it: the same code (41,574 B) with other names, +13 B. 14.49 KB until `searchParam` read the address after the
  // step out of a menu's history entry, not in the middle of it: 14,844 B. 14.5 KB until a boundary took the error of any
  // child (`#core`, which this leaves out): the same code (40.63 KB) with other names, +10 B. 14.53 KB until all
  // `linked` and `reactive` values shared their getter, which leaves a server's memory with its page: +5 B.
  // 14.54 KB until `searchParam` kept to the number of changes of the address that browsers take: +0.12 KB, for apps that
  // import it.
  'store-full': 14.67 * 1024,
  // 4.25 KB until prefetched pages respected `no-store` and were evicted once expired, and pages
  // under their own security policies loaded as documents (audit, 0.8.1): +0.1 KB.
  // 4.35 KB until client navigation kept what the visitor did (2026-12-11, correctness fixes from the GPT audit):
  // the `+loading` page waits for the guards (finding 47, +15 B), and a field shows the record the server sent
  // instead of the one typed into before (finding 48, +276 B), and an opened `<details>` stays open
  // (finding 53, +59 B). History entries know their place, so a refused Back or Forward is walked back
  // instead of pushed (finding 49, +111 B), and keep their reading position while they are current
  // (finding 50, +68 B). Forms are encoded as HTML says (finding 51, +78 B), and one answered on its own page
  // keeps the reading position and the focus (finding 55, +64 B). A form answered with a file or JSON shows
  // that answer instead of asking again with a GET (finding 35, +132 B; only a type that cannot run a script
  // is opened from the copy held, the rest is downloaded, +58 B), and completion reports the final URL after a
  // redirect (finding 56, +11 B).
  // 5.18 KB until prefetched pages were bounded (audit finding 09, +101 B): each is let go by its own timer when
  // it expires, the oldest go past 32 pages or 8 MB, and a request nothing waits for is stopped.
  // 5.28 KB until what is chosen in an open overlay stayed chosen (+69 B): a navigation waits for the step back
  // of an overlay that closed on the click, the entries of overlays still open are stepped over where the top
  // one used to be replaced, and a link to a place on the page gets its entry once the overlay's is left.
  // 5.35 KB until that wait got an end (+35 B): a step the browser never delivers is given up after a second.
  // 5.38 KB until a form saved after client navigation sent the record on screen (audit of 2026-12-12): in the
  // morph, a field's record is its form owner's wherever it is (finding 57), checkboxes and radios keep the
  // `value` the server sent (58), form-associated custom elements of another record are replaced (70) and ids
  // are read past a form's fields (60), +341 B; in the router, the `+loading` page covers the page through the
  // outlet's slot instead of taking it out (59) and a form's attributes are read past its fields (60), +111 B.
  // 5.82 KB until a defined custom element was left to run its own DOM while the server sent the same markup for
  // it, and replaced when it sent other markup (found building www.fyrqo.com from Prismora's elements): the
  // markup the server sent for each one is noted as it enters the page, +117 B (5,950 → 6,067 B).
  // 5.93 KB until Back to a place the page was not tall enough for yet kept it: the entry holds the position owed,
  // it is tried again as the page grows (a ResizeObserver) and given up when the visitor scrolls, +125 B
  // (6,067 → 6,192 B; found by Prismora's changelog test in Firefox).
  // 6.06 KB until fetched pages were parsed through the `fyrqo` Trusted Types policy, and a form posted by the
  // router sent an idempotency key and refused a second submission while the first was on its way (RFC 0018):
  // +194 B, 6,192 → 6,386 B.
  // 6.24 KB until the same renaming (metrics and readiness defaults; no router code changed), +5 B (6,386 → 6,391 B).
  // 6.25 KB until the navigation request header was named once in the defaults, for the router, the handler and
  // both runtimes, instead of written in each: the imported name stays a binding (+10 B minified), +11 B
  // (6,391 → 6,402 B).
  // 6.26 KB until client navigation ran an inline module script only once per text (RFC 0017): Chromium keeps
  // every inline module it runs until the page closes, and running the island loader again on each visit to a page
  // with islands kept about 1 KB per navigation (found by e2e/leaks.test.ts), +56 B (6,409 → 6,465 B).
  // 6.32 KB until one path rule for every option (see `store`), which the document-policy check uses: +4 B.
  // 6.33 KB until the page is watched as it grows only while a scroll position is owed (an observer of <html> for the
  // page's whole life made an app's own resize a "ResizeObserver loop" error): +17 B (6,470 → 6,487 B).
  // 6.34 KB until a custom element the router starts again leaves the boxes it sits in where they were scrolled (a
  // sidebar went to its top on every page while the new element drew): +97 B (6,487 → 6,584 B).
  // 6.43 KB until the router's code for pages with their own stylesheets (RFC 0009, `css.split`) was added behind a
  // build define: an app without it ships none of it, +4 B brotli, which the new defaults alone add (measured with no
  // router change; 6,584 → 6,588 B).
  // Shadow links and reload opt-outs across host boundaries add 0.04 KB.
  // Bound pending fetches, release stale replies and retain focus, nonces and nested scroll positions.
  // 7.04 KB until a page change stopped waiting for a frame that does not come, and wrote to `<html>` only what
  // changes: a click then styles the page being left once, not up to four times (+40 B).
  // 7.08 KB until a page the router leaves to the browser was loaded again when its address is the open one, with
  // another fragment or the same (it was only scrolled to, and asked for again without end): +40 B, 7,212 → 7,252 B.
  // 7.09 KB until the scripts of a fetched page obeyed its own policy under `'strict-dynamic'`, and a page that could
  // not be put in whole was loaded by its final address, also after a form: +29 B, 7,252 → 7,281 B.
  // 7.12 KB until a form without an answer stayed on the page, marked, to be sent again as the same request (an upload
  // included), and had no time limit of its own: +158 B, 7,281 → 7,439 B.
  // 7.27 KB until a change let go of the pages fetched before it, whoever makes it: +16 B, 7,436 → 7,452 B.
  // 7.28 KB until an island with the same inputs stayed while its children changed: the marks around them are found in
  // the fetched page, and what is between them is morphed by itself: +133 B, 7,452 → 7,585 B.
  // 7.41 KB until a custom element in a layout took what the server changed, where it started again with all that is in
  // it: what was sent for it, what is sent now and what is on screen are compared: +317 B, 7,585 → 7,902 B.
  // 7.72 KB until the progress showed on while the browser loads a page that the router leaves to it, and a form that was
  // answered was not marked as one that was not sent: +30 B, 7,903 → 7,933 B.
  // 7.75 KB until Chrome's developer tools showed the fields of a posted form: +11 B, 7,933 → 7,944 B.
  // 7.76 KB until what is open over the page in a shadow root closed with it (about 95 B), and what stays was right in
  // more cases: children that an element sorted, a choice among other options, a field with another name, a text in a
  // slot, an island that waits in another language, nothing moved for what goes: +239 B, 7,944 → 8,183 B.
  // 8 KB until a page change left alone what is not the page's, and left to the browser what is the browser's: the focus
  // after Back and at a section (about 150 B), shadow roots that the server writes (150 B), what other scripts put on
  // the page and frames that only change their place (250 B), fields and dialogs of component libraries (90 B), files,
  // which the browser loads under the name the server gives (150 B), the end of a session and the answer of a newer
  // version to a form (270 B), an address that the app changed, a policy with `sandbox`: +1,253 B, 8,183 → 9,436 B.
  // 9.22 KB until closing a menu or a dialog took back neither a frame of the page nor the address that the page was given
  // while it was open, and Back went past the entry that stays for a frame: +196 B, 9,436 → 9,632 B.
  // 9.41 KB until the build wrote the regex of the paths each `+loading` page is for, and a few tests of links and
  // timers were said in fewer words: -145 B, 9,632 → 9,487 B.
  // 9.28 KB until a page kept its one address however an overlay closes, and a menu that closes stopped no link to
  // another site and no download chosen in it: +107 B, 9,487 → 9,594 B.
  // 9.38 KB until the router started and went on where a browser takes no more changes of the history: +0.01 KB.
  // 9.4 KB until a press during an animated page change reached what is under it (see `loader`): +0.19 KB.
  router: 9.6 * 1024,
  // With `css.split`: the next page's new stylesheets are added before the swap, off (`media="not all"`) until it,
  // waited for up to `navigation.cssTimeout`, and a prefetched page's are fetched ahead: +327 B (6,588 → 6,915 B).
  // Load missing route sheets only on navigation, respecting integrity and media.
  // 7.27 KB until the same change. 7.32 KB until the three after it: +230 B, 7,443 → 7,673 B. 7.5 KB until a link that
  // is clicked at once was asked for once (the router without split CSS is 3 B smaller with it): +17 B, 7,690 B.
  // 7.52 KB until the children of an island changed by themselves (see `router`): +145 B, 7,692 → 7,837 B.
  // 7.66 KB until a custom element in a layout stayed (see `router`): +288 B, 7,837 → 8,125 B.
  // 7.94 KB until scroll positions were read before the next page's sheets are in: +11 B, 8,125 → 8,136 B.
  // 7.95 KB until the progress showed on (see `router`): +41 B, 8,136 → 8,177 B.
  // 7.99 KB until Chrome's developer tools showed a form's fields (see `router`): +8 B, 8,177 → 8,185 B.
  // 8 KB until more stayed right over a page change (see `router`): +243 B, 8,185 → 8,428 B.
  // 8.24 KB until a page change left alone what is not the page's (see `router`): +1,231 B, 8,428 → 9,659 B.
  // 9.44 KB until closing a menu took back neither a frame nor an address (see `router`): +204 B, 9,659 → 9,863 B.
  // 9.64 KB until the build wrote the regexes of `+loading` pages (see `router`): -140 B, 9,863 → 9,723 B.
  // 9.51 KB until a page kept its one address however an overlay closes (see `router`): +93 B, 9,723 → 9,816 B.
  // 9.6 KB until the same change.
  // 9.62 KB until a press during an animated page change counted (see `loader`): +0.19 KB.
  'router-split': 9.82 * 1024,
  'stream-swap': 0.25 * 1024,
  // Only islands that render `<Image>` load it (RFC 0005): the markup rules and the loader URLs.
  // 1.5 KB until the rules became one source with the program in Duoryn, in plain records: +60 B, 1,534 → 1,594 B.
  image: 1.56 * 1024,
  // Only translated apps load it (RFC 0007), the app's locale list included.
  // Match loading placeholders against locale-neutral routes. Translated path tables are opt-in.
  i18n: 1.78 * 1024,
  'i18n-switch': 1 * 1024,
  preference: 0.75 * 1024,
  // Measured from RFC 0019's typed errors on: 821 B before them. Typed errors (`throw: false`), `timeout`, the hooks
  // and the retry loop are in `createClient` (+496 B, 1,317 B); the retry policy is `backoff()`, its own module.
  // 1.3 KB until operations that declare `security` (RFC 0019 step 9): the `auth` hook's two calls and the one
  // try again after a 401 are in `createClient` (+77 B, 1,386 B); `credentials()` is its own module.
  // Validate path segments, handle non-JSON bodies and release stream deadlines after headers.
  // 1.63 KB until a call that changed something let go of the pages client navigation fetched ahead: +46 B,
  // 1,662 → 1,708 B.
  // 1.67 KB until `isNetworkError()` and the 401 that outlives a sign-in dialog (RFC 0055): +35 B for noting the
  // failures of the network, and +23 B for reading that 401 in time, 1,766 B. The function itself is a module of its own.
  client: 1.73 * 1024,
  // Opt-in file uploads, cursor pagination and incremental JSON events (RFC 0019).
  // The same response and cancellation rules apply to data methods.
  // 2.31 KB until a call that changed something let go of the pages fetched ahead (see `client`): +47 B, 2,412 B.
  // 2.36 KB until the same change as in `client`: 2,461 B.
  'client-data': 2.41 * 1024,
  // `backoff()`: exponential backoff with full jitter, idempotent methods, `Retry-After` (+387 B, 1,704 B). 1.67 KB
  // until the `auth` hook (+77 B, 1,768 B). 1.73 KB until the rebase onto stores across instances (#160): the same
  // code compresses 5 B worse with main's changes around it (1,773 B). 1.74 KB until the API reference page (RFC
  // 0031): the same code, byte for byte the same length, but the minifier names three helpers the other way round
  // and brotli finds 20 B less to share (1,793 B).
  // Includes the base client and its response handling. 2 KB until the change of `client`: +48 B, 2,093 B.
  // 2.05 KB until the same change as in `client`: 2,152 B.
  'client-retry': 2.11 * 1024,
  // `credentials()`: the `WWW-Authenticate` challenges, and the credential where each scheme says (+482 B, 1,868 B).
  // Then only Fyrqo's own missing-credential 401 is sent again, read from the problem's `type` (+38 B, 1,906 B).
  // Includes the base client and its response handling. 2.14 KB until the change of `client`: +48 B, 2,230 B.
  // 2.18 KB until the `init` option (RFC 0055): +4 B here, 2,233 B, and +9 B in `client`, inside its budget.
  // 2.19 KB until the same change as in `client`: 2,269 B.
  'client-auth': 2.22 * 1024,
}

export interface Size {
  name: keyof typeof BUDGETS
  min: number
  gzip: number
  brotli: number
  budget: number
}

const at = (specifier: string): string => Bun.resolveSync(specifier, import.meta.dir)

/** What the build defines in a translated app (two locales, every other option at its default). */
const I18N_DEFINE = {
  __FYRQO_I18N_PATHS__: 'false',
  __FYRQO_I18N_PAGES__: 'false',
  __FYRQO_I18N_ONE_ADDRESS__: 'false',
  __FYRQO_I18N__: JSON.stringify(
    runtimeConfig(resolveI18n('.', { source: 'en', locales: ['en', 'es'] })),
  ),
}

function size(name: keyof typeof BUDGETS, bytes: Uint8Array): Size {
  return {
    name,
    min: bytes.byteLength,
    gzip: gzipSync(bytes).byteLength,
    brotli: brotliCompressSync(bytes).byteLength,
    budget: BUDGETS[name],
  }
}

/** Builds and measures every client bundle. */
export async function measureSizes(): Promise<Size[]> {
  const tmp = mkdtempSync(join(tmpdir(), 'fyrqo-size-'))
  const measure = async (
    name: keyof typeof BUDGETS,
    code: string,
    external: string[] = [],
    file?: string,
    define?: Record<string, string>,
    lazy?: RegExp,
  ): Promise<Size> => {
    // A side-effect-only module is measured as the entry itself (an import of it would be shaken).
    const entry = file ?? join(tmp, `${name}.ts`)
    if (!file) writeFileSync(entry, code)
    const result = await Bun.build({
      entrypoints: [entry],
      target: 'browser',
      minify: true,
      format: 'esm',
      external,
      // What a production build defines in every browser module, so code for development or a server is measured as
      // shipped: dropped.
      define: {
        ...builtInEnv(false),
        ...BROWSER_DEFINE,
        __FYRQO_PAGE_FILES__: 'false',
        ...define,
      },
      // `<Image>` is TSX: compiled as the build compiles islands.
      plugins: [
        fyrqoPlugin({ mode: 'dom', root: tmp }),
        // Modules loaded with `import()` on first use: their own chunk, measured on their own.
        {
          name: 'lazy',
          setup(b) {
            if (lazy) b.onResolve({ filter: lazy }, (a) => ({ path: a.path, external: true }))
          },
        },
      ],
    })
    if (!result.success) throw new Error(result.logs.map((l) => l.message).join('\n'))
    return size(name, new Uint8Array(await (result.outputs[0] as Blob).arrayBuffer()))
  }
  const q = (specifier: string) => JSON.stringify(at(specifier))
  try {
    const { SWAP_SCRIPT } = await import('#server/runtime')
    return [
      await measure('runtime', `export * from ${q('#core')}\nexport * from ${q('#dom')}`),
      await measure('loader', '', [], at('#dom/loader'), { __FYRQO_ISLAND_LIFECYCLE__: 'false' }),
      await measure('loader-router', '', [], at('#dom/loader-router'), {
        __FYRQO_ISLAND_LIFECYCLE__: 'false',
      }),
      await measure('loader-lifecycle', '', [], at('#dom/loader'), {
        __FYRQO_ISLAND_LIFECYCLE__: 'true',
      }),
      await measure('store', `export { defineStore, useStore } from ${q('#store')}`, ['#core']),
      await measure('store-full', `export * from ${q('#store')}`, ['#core']),
      // As an app's build defines it: without `css.split`, then with it (the code for pages' own stylesheets).
      await measure('router', '', ['#core'], at('#dom/router'), {
        __FYRQO_CSS_SPLIT__: 'false',
        __FYRQO_I18N_ON__: 'false',
        __FYRQO_I18N_ONE_ADDRESS__: 'false',
      }),
      await measure('router-split', '', ['#core'], at('#dom/router'), {
        __FYRQO_CSS_SPLIT__: 'true',
        __FYRQO_I18N_ON__: 'false',
        __FYRQO_I18N_ONE_ADDRESS__: 'false',
      }),
      size('stream-swap', new TextEncoder().encode(SWAP_SCRIPT)),
      // The compiled `<Image>` imports the DOM runtime as `@fyrqo/dom`, the specifier the compiler emits.
      await measure('image', `export { Image } from ${q('#image')}`, ['#core', '@fyrqo/dom']),
      await measure(
        'i18n',
        `export { l, locale, locales, m, plural, select, setLocale, t } from ${q('#i18n')}`,
        ['#core'],
        undefined,
        I18N_DEFINE,
        /\/swap\.ts$/,
      ),
      await measure(
        'i18n-switch',
        `export { switchLocale } from ${q('#i18n/swap')}`,
        ['#core', '#dom/morph'],
        undefined,
        I18N_DEFINE,
        // Link rules: in the runtime already.
        /\/link\.ts$/,
      ),
      await measure('preference', `export { preference } from ${q('#store')}`, ['#core']),
      await measure('client-data', `export { createDataClient } from ${q('#openapi/client')}`),
      await measure('client', `export { createClient } from ${q('#openapi/client')}`),
      await measure(
        'client-retry',
        `export { backoff, createClient } from ${q('#openapi/client')}`,
      ),
      await measure(
        'client-auth',
        `export { createClient, credentials } from ${q('#openapi/client')}`,
      ),
    ]
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}
