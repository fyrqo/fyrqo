/** What tells a process that it is a browser: a store looks for a `document`, `connect()` for the page's address. */
const PAGE = ['document', 'location'] as const

/**
 * Makes this process one of a server, and gives the function that undoes it. A browser test file that ran before in this
 * process may have left a page.
 */
export function leavePage(): () => void {
  const page = PAGE.map(
    (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  )
  for (const name of PAGE) Reflect.deleteProperty(globalThis, name)
  return () => {
    for (const [name, had] of page)
      if (had) Reflect.defineProperty(globalThis, name, had)
      else Reflect.deleteProperty(globalThis, name)
  }
}

/** Runs `run` as code of a server. */
export function asServer<T>(run: () => T): T {
  const back = leavePage()
  try {
    return run()
  } finally {
    back()
  }
}
