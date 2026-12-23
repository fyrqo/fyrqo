/** Work a request hands over to run after its answer, on a host that stops the process when the function ends. */
export interface Background {
  /** The platform's `waitUntil`: what `ctx.defer`, a sent job and a cached page's refresh use. */
  waitUntil(task: Promise<unknown>): void
  /**
   * Resolves when all of it is done, with what it handed over itself. After `within` ms it gives up with a line in the
   * log: the answer must be out before the host stops the function.
   */
  done(within?: number): Promise<void>
}

/** A function's `waitUntil`: the function awaits `done()` before it ends, so no work is lost. */
export function background(): Background {
  const tasks = new Set<Promise<unknown>>()
  return {
    waitUntil(task) {
      const run = Promise.resolve(task)
        .catch((e) => console.error('[fyrqo] waitUntil task failed:', e))
        .finally(() => tasks.delete(run))
      tasks.add(run)
    },
    async done(within) {
      let timer: ReturnType<typeof setTimeout> | undefined
      let late = false
      const limit = new Promise<void>((resolve) => {
        if (within === undefined) return
        timer = setTimeout(() => {
          late = true
          resolve()
        }, within)
      })
      while (tasks.size > 0 && !late) await Promise.race([Promise.all(tasks), limit])
      clearTimeout(timer)
      if (tasks.size > 0)
        console.error(
          `[fyrqo] ${tasks.size} task(s) after the answer (ctx.defer, jobs) were not done when the function's time was up: give the function a longer timeout`,
        )
    },
  }
}
