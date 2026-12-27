/**
 * The global keys Fyrqo's parts share, each defined once. `Symbol.for`, so two copies of the runtime on one page (or
 * a bundle and a test) still meet; `@__PURE__`, so a bundle keeps only the keys it uses.
 */

/** The page's stores (on `globalThis`), and a request's (in its scope, shared by its renders). */
export const STORES_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.stores')
/** Each store's snapshot function, in a render scope only: the state that render hands to the browser. */
export const STATE_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.state')
/** The request's URL, in its scope (route-scoped stores check it). */
export const URL_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.url')
/** What a page's loaders hand out as promises, in the request's scope. */
export const PROMISES_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.promises')
/** The locale, catalog and link options of a render, in its scope. */
export const I18N_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.i18n')
/** The reader's preference values for a render, in its scope. */
export const PREFS_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.prefs')
/** The preferences an app declares (on `globalThis`), which the build reads. */
export const PREFERENCES_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.preferences')
/** What the translation runtime gives the client router for a swap of locale (on `globalThis`). */
export const SWAP_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.swap')
/** The client router's navigation state (on `globalThis`). */
export const NAVIGATION_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.navigation')
/** The page's Trusted Types policy (on `globalThis`): made by the service worker's registration, or else on first use. */
export const TRUSTED_TYPES_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.trustedTypes')
/** In development, the listener all copies of the DOM runtime use for delegated events (on `document`). */
export const DISPATCH_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.dispatch')
/** The Cloudflare adapter's options (on `globalThis`), so a module bundled twice sees the same. */
export const CLOUDFLARE_OPTIONS_KEY: unique symbol = /* @__PURE__ */ Symbol.for(
  'fyrqo.cloudflare.options',
)
/**
 * The request's session holder (`{ session }`, the session made when read), in its scope: `session`-scoped stores
 * load from it and save to it.
 */
export const SESSION_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.session')
/** What runs when the request's response is ready, before its session is written (a `Set` of functions). */
export const END_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.end')
/** Hands the host work of the request to finish after its answer (a function), in the request's scope. */
export const WAIT_UNTIL_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.waitUntil')
/** On the `fetch` that `mockFetch` of `fyrqo/test` puts in place: `fetchPublic` asks that one too. */
export const MOCK_FETCH_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.mockFetch')
/** The persisted stores that reflect fields onto `<html>` (on `globalThis`), which the build reads. */
export const REFLECT_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.reflect')
/** What props that follow a signal (`liveProps`) bring along. No text: a spread object can come from JSON. */
export const LIVE_PROPS: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.live')
/** The start of the storage key of the copies that `resource` saves (`cacheKey`): the router clears them with a session. */
export const RESOURCE_COPY = 'resource:'
/** The number of the build whose browser code a page has (on `globalThis`): those copies are for that code only. */
export const BUILD_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.build')
/** What before-paint scripts hand to the page's runtime (`set` in `fyrqo/before-paint`, `bootValue`), on `globalThis`. */
export const BOOT_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.boot')
/** What says for a function of Fyrqo's that it can answer at once (`./at-once.ts`), on `globalThis`. */
export const AT_ONCE_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.atOnce')
/** The same for the compressor's function. */
export const COMPRESS_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.compress')
