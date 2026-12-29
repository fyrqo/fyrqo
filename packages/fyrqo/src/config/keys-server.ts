/**
 * Shared keys as in `./keys.ts`, for the server alone: a built server has many modules twice, in the app and around it.
 * They have a file of their own since a browser's bundle takes `./keys.ts` in.
 */

/** On the error that says that the client of a request has left (`./left.ts`). */
export const LEFT_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.left')
/** What says for a function of Fyrqo's that it can answer at once (`./at-once.ts`), on `globalThis`. */
export const AT_ONCE_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.atOnce')
/** The same for the compressor's function. */
export const COMPRESS_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.compress')
/** What says the constants that a program beside the app asks for, on `globalThis`. */
export const GIVEN_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.given')
/** Which file an answer is. */
export const FILES_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.files')
/** On an answer whose body is there as a whole: that body (`bodies` of the router's codecs). */
export const BODY_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.body')
/** On an answer whose body is all there: what it is made of (`./made.ts`). */
export const MADE_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.made')
/** On a request of the host's: gives the same for another address (`readdressed`). */
export const READDRESS_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.readdress')
/** On a request of the host's: one header, without the `Headers` of all (`sentHeader`). */
export const HEADER_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.header')
/** On a request of the host's: what a body that cannot be read is told as (`bodyInput`). */
export const BODY_ERRORS_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.bodyErrors')
/** On `globalThis`: makes a storage as `AsyncLocalStorage` is, on a host that has a quicker one. */
export const ASYNC_CONTEXT_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.asyncContext')
/** On a server's own platform object: makes the plain one that an app gets as `ctx.platform`. */
export const PLAIN_KEY: unique symbol = /* @__PURE__ */ Symbol.for('fyrqo.plain')
