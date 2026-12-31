/**
 * Which failures were the connection's (RFC 0055). Chrome, Firefox and Safari each say it in other words, and in a
 * `TypeError`, as a mistake of the app is. So the client notes them here, where it waited for an answer.
 */
export const lost = /* @__PURE__ */ new WeakSet<object>()

/**
 * Whether a call failed because no answer came: no connection, or a server that nobody can reach. `false` for a
 * timeout (`error.name === 'TimeoutError'`), a call that its `signal` ended, and an answer, also one that breaks off.
 * An answer that CORS keeps from the page counts as none: a browser does not tell the page which it was.
 */
export function isNetworkError(error: unknown): boolean {
  return error instanceof Error && lost.has(error)
}
