/**
 * Runs `run` as code of a server: a browser test file that ran before in this process may have left a `document`, and a
 * store that finds one takes the process for a browser.
 */
export function asServer<T>(run: () => T): T {
  const doc = Object.getOwnPropertyDescriptor(globalThis, 'document')
  if (doc) Reflect.deleteProperty(globalThis, 'document')
  try {
    return run()
  } finally {
    if (doc) Reflect.defineProperty(globalThis, 'document', doc)
  }
}
