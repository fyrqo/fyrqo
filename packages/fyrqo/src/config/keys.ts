/**
 * The global keys Fyrqo's parts share, each defined once. `Symbol.for`, so two copies of the runtime on one page (or
 * a bundle and a test) still meet; `@__PURE__`, so a bundle keeps only the keys it uses.
 */

/** The page's stores (on `globalThis`), and a request's (in its render scope). */
export const STORES_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.stores')
/** Each store's snapshot function, in a render scope: the state handed to the browser. */
export const STATE_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.state')
/** The request's URL, in its render scope (route-scoped stores check it). */
export const URL_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.url')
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
