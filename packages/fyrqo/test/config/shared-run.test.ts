import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test'
import { LOST, SharedRun, shared } from '#config/shared-run'

/** What a Worker's runtime makes of a run when it ends the request that works on it: who waits gets an error. */
const cut = <T>(run: SharedRun<T>): void => {
  const word = Promise.reject(
    new Error('This promise was created by a request that has since ended'),
  )
  word.catch(() => {})
  Reflect.set(run, 'done', word)
}

/** Work under a test's control: each run waits until `end` is called with its number. */
function work() {
  const runs: { end: (value: string) => void; fail: (error: Error) => void }[] = []
  let run: SharedRun<string> | undefined
  const begin = (longest?: number): SharedRun<string> => {
    run = new SharedRun(
      () => new Promise<string>((end, fail) => void runs.push({ end, fail })),
      longest,
    )
    return run
  }
  return {
    runs,
    current: () => run,
    begin,
    ask: (longest?: number) =>
      shared(
        () => run,
        () => begin(longest),
      ),
  }
}
const settle = () => new Promise((next) => setImmediate(next))

describe('a run that several requests share', () => {
  test('is begun once, and all get what it gives, also those who come after its end', async () => {
    const w = work()
    const all = [w.ask(), w.ask(), w.ask()]
    await settle()
    expect(w.runs).toHaveLength(1)
    w.runs[0]?.end('one')
    expect(await Promise.all(all)).toEqual(['one', 'one', 'one'])
    expect(await w.ask()).toBe('one')
    expect(w.runs).toHaveLength(1)
  })

  test('that fails gives its error to those who wait; the next request begins it anew', async () => {
    const w = work()
    const all = [w.ask(), w.ask()].map((p) => p.catch((e) => `failed: ${e.message}`))
    await settle()
    w.runs[0]?.fail(new Error('no'))
    expect(await Promise.all(all)).toEqual(['failed: no', 'failed: no'])
    expect(w.current()?.over).toBe(true)
    const again = w.ask()
    await settle()
    w.runs[1]?.end('two')
    expect(await again).toBe('two')
  })

  test('never leaves an error nobody hears: its request may be gone', async () => {
    const heard: unknown[] = []
    const hear = (e: unknown) => void heard.push(e)
    process.on('unhandledRejection', hear)
    try {
      new SharedRun(async () => {
        throw new Error('nobody waits')
      })
      await Bun.sleep(5)
      expect(heard).toEqual([])
    } finally {
      process.off('unhandledRejection', hear)
    }
  })

  test('whose request the host ends is begun anew by one of those who come, the others wait for that', async () => {
    const w = work()
    void w.ask()
    await settle()
    const run = w.current()
    if (!run) throw new Error('no run')
    cut(run)
    const others = [w.ask(), w.ask(), w.ask()]
    await settle()
    expect(w.runs).toHaveLength(2)
    w.runs[1]?.end('two')
    expect(await Promise.all(others)).toEqual(['two', 'two', 'two'])
    expect(await run.goesOn()).toBe(false)
  })
})

describe('a run that takes too long', () => {
  beforeEach(() => void jest.useFakeTimers())
  afterEach(() => void jest.useRealTimers())
  /** The time goes on, and what waited for it does too. */
  const pass = async (ms: number) => {
    jest.advanceTimersByTime(ms)
    for (let n = 0; n < 20; n++) await Promise.resolve()
  }

  test('is begun anew for those who wait, and still gives the first its answer', async () => {
    const w = work()
    const first = w.ask(1000)
    await pass(400)
    const others = [w.ask(1000), w.ask(1000)]
    await pass(500)
    expect(w.runs).toHaveLength(1)
    await pass(200)
    expect(w.runs).toHaveLength(2)
    w.runs[1]?.end('two')
    expect(await Promise.all(others)).toEqual(['two', 'two'])
    w.runs[0]?.end('one')
    expect(await first).toBe('one')
  })

  test('is over for others, but goes on', async () => {
    const w = work()
    const run = w.begin(1000)
    await pass(1500)
    const seen = [run.joined(), run.goesOn()]
    await pass(1)
    expect([run.over, ...(await Promise.all(seen))]).toEqual([true, LOST, true])
    w.runs[0]?.end('late')
    expect(await run.result()).toBe('late')
    expect([run.over, await run.goesOn(), await run.joined()]).toEqual([false, false, 'late'])
  })

  test('without a limit is waited for, however long it takes', async () => {
    const w = work()
    const all = [w.ask(), w.ask()]
    await pass(24 * 60 * 60 * 1000)
    expect(w.runs).toHaveLength(1)
    w.runs[0]?.end('at last')
    expect(await Promise.all(all)).toEqual(['at last', 'at last'])
  })
})
