/**
 * What bounds each collection the framework keeps for the life of a page or a server (RFC 0017): every module-level
 * `Map`, `Set`, array or object that code adds to, in every area an app runs (everything in `packages/fyrqo/src` but
 * the CLI and the compiler, which run at build time), and every `static` collection behind a lock or a cell in the
 * crates' `src`. A collection is one of:
 *
 * - `limit`: capped by these exports of `packages/fyrqo/src/config/defaults.ts` (an app changes them through the
 *   option each is the default of; the crates read the same values from the generated `defaults.rs`);
 * - `keys`: one entry per key from a set the app's code or config fixes (a store id, a channel, a locale), so it is
 *   as large as the app, never as its traffic;
 * - `emptied`: each entry leaves when what it is for ends (a render, a dev server).
 *
 * `WeakMap`s and `WeakSet`s need no entry, nor does a collection nothing adds to after it is made. `scripts/bounds.test.ts`
 * fails on a collection with no entry here, and on an entry with no collection.
 */
export type Bound = { limit: readonly string[] } | { keys: string } | { emptied: string }

const limit = (...names: string[]): Bound => ({ limit: names })
const keys = (why: string): Bound => ({ keys: why })
const emptied = (why: string): Bound => ({ emptied: why })

/**
 * By `<file under packages/fyrqo/src>:<name>` (`<name>.<field>` for a collection a module-level object holds), or
 * `crates/<crate>/src/<file>:<NAME>`.
 */
export const BOUNDS: Record<string, Bound> = {
  'crates/fyrqo/src/beside.rs:KEPT': limit('BESIDE_ERROR_NAMES'),
  'crates/fyrqo/src/i18n.rs:REPORTED': limit('I18N_REPORTS'),
  'crates/fyrqo/src/schema.rs:PATTERNS': limit('SCHEMA_PATTERN_CACHE'),
  'crates/fyrqo/src/webhooks.rs:SEEN': limit('WEBHOOK_REPLAY_MAX_ENTRIES'),
  'crates/fyrqo/src/inventory.rs:REPORTED': limit('SECURITY_REPORT_MAX_ENTRIES'),
  'crates/fyrqo/src/wasm/host.rs:MACHINES': keys(
    'One for each `.duo` file on a thread that called it, of at most 16 MB: a call takes it out and puts it back.',
  ),
  'crates/fyrqo-server/src/turns.rs:TURNS': emptied(
    'The files of `ctx.kv`, `ctx.db` and `ctx.files` that are open or written now; the next new one drops the others.',
  ),
  'crates/fyrqo-macros/src/found.rs:LEFT': emptied(
    'In the compiler, for one crate: what the build found in it, and each attribute takes its line away.',
  ),
  'crates/fyrqo/src/store.rs:ONCE': keys(
    'The `sync` stores warned about once (no pub/sub adapter, or not an `app` store), by id and message (as `store/sync.ts:warned`).',
  ),
  'crates/fyrqo/src/store.rs:WARNED': keys(
    'Development only: the `app` stores warned about once, by id (as `store/store.ts:warned`).',
  ),
  'serve/log.ts:pipes': keys(
    'One for standard output and one for standard error, each with `LOG_BUFFER_BYTES` of lines at most.',
  ),
  'serve/program.ts:programs': keys(
    'One entry per program a build made: one for a server, and one per version of a `.duo` file in development.',
  ),
  'config/selection.ts:compiled': keys(
    'One regex per path pattern the config and the app write (headers, rateLimit, route lists, a store’s routes); never a request’s path.',
  ),
  'core/reactive.ts:queue': emptied('The effects a batch scheduled, run and dropped when it ends.'),
  'server/props.ts:getters': keys('One for each name that the app’s components give a property.'),
  'server/props.ts:calls': keys('One for each list of such names in the app’s code.'),
  'server/runtime.ts:outers': emptied(
    'One for each value that is read inside another, as deep as the page.',
  ),
  'server/runtime.ts:places': emptied('As `outers`.'),
  'dom/morph.ts:tied': emptied('The moved elements of one morph, dropped when it ends.'),
  'adapters/cloudflare/dev.ts:running': keys(
    'One worker per app root `fyrqo dev` serves, and dropped when it stops.',
  ),
  'dom/morph.ts:modules': keys(
    "The texts of the inline module scripts of the app's pages (the island loader, and any a page has).",
  ),
  'dom/navigation.ts:g[NAVIGATION_KEY].layers': emptied(
    'The overlays open on the page (a dialog, a drawer), each with its history entry; one leaves as it closes.',
  ),
  'dom/navigation.ts:g[NAVIGATION_KEY].held': emptied(
    "History entries an overlay waits to add while a step back is still on its way; they're added when it lands.",
  ),
  'serve/failures.ts:hearers': emptied(
    'The servers that run in this process, each of which leaves when it has stopped.',
  ),
  'dom/router.ts:loadingSheets': emptied(
    "The next page's new stylesheets (`css.split`), added before its swap and dropped at the swap.",
  ),
  'dom/router.ts:prefetched': limit('NAV_PREFETCH_MAX_ENTRIES', 'NAV_PREFETCH_MAX_BYTES'),
  'dom/router.ts:files': emptied(
    'The addresses of the links on a page that turned out to be files, dropped when another page opens.',
  ),
  'dom/router.ts:focused': limit('NAV_FOCUS_MAX_ENTRIES'),
  'dom/runtime.ts:made': keys(
    'The HTML of each template in the modules a page has loaded, taken over by `alike` when an island compares them.',
  ),
  'dom/runtime.ts:alike': keys('The templates in the modules a page has loaded, by their tags.'),
  'dom/runtime.ts:known': emptied(
    'The form fields of the islands that started while the page was loading, dropped once it has loaded.',
  ),
  'openapi/validate.ts:patterns': limit('SCHEMA_PATTERN_CACHE'),
  'data/turns.ts:lines': emptied(
    'The files somebody writes to now, and who waits for each; one leaves with its last writer.',
  ),
  'jobs/zone.ts:formats': keys(
    'One date formatter per time zone the schedules of `src/jobs` name.',
  ),
  'realtime/server.ts:hubs': keys(
    "One hub per channel module (`src/channels/`); a hub's rooms are dropped when their last connection leaves.",
  ),
  'realtime/server.ts:subscriptions': keys(
    "One pub/sub subscription per channel module's hub (`drivers.pubsub`), the hub's own; dropped with it.",
  ),
  'server/route-handler.ts:channelInfos': keys(
    'One `ctx.route` per channel module (`src/channels/`); a name that is no channel never gets one.',
  ),
  'server/cache.ts:apps': keys(
    'One response cache per app the process serves; its renders, tags and build copies are bounded by `app.cache.maxEntries` or leave when done.',
  ),
  'server/cache.ts:hosts': limit('CACHE_MAX_HOSTS'),
  'server/webhooks.ts:seen': limit('WEBHOOK_REPLAY_MAX_ENTRIES'),
  'server/i18n.ts:reported': limit('I18N_REPORTS'),
  'server/inventory.ts:reported': limit('SECURITY_REPORT_MAX_ENTRIES'),
  'server/cache.ts:locales': keys("The app's locales (`i18n.locales`)."),
  'server/cache.ts:variants': keys("The app's codec types (`codecs` in src/hooks.ts)."),
  'config/bodies.ts:bodies': emptied(
    'It holds nothing itself: a body is kept on its answer, and goes with it.',
  ),
  'server/outbound.ts:origins': emptied(
    'The origins `fetch` calls are in flight to or waiting for; one leaves when its last call ends.',
  ),
  'server/session-owner.ts:homes': keys(
    'The owners of sessions, one per app with sessions that the process serves.',
  ),
  'server/session.ts:unusable': keys(
    'Why sessions have no usable keys: the few messages `sessionKeys` gives (none set, too short), per variable name.',
  ),
  'server/session.ts:keys': keys(
    'One key per session secret the app is given (the current one and those rotated out).',
  ),
  'store/drivers.ts:shared': keys(
    'One driver per kind of browser storage (local, session, IndexedDB).',
  ),
  'store/resource.ts:layers': emptied(
    'The optimistic updates still waiting for their mutation; each leaves when it settles or is undone.',
  ),
  'store/resource.ts:cache': limit('RESOURCE_MAX_ENTRIES', 'RESOURCE_GC_TIME'),
  'store/store.ts:warned': keys('Development only: the `app` stores warned about once, by id.'),
  'store/sync.ts:warned': keys(
    'The `sync` stores warned about once (no pub/sub adapter, or not an `app` store), by id.',
  ),
}
