/**
 * End-to-end: local dates and lines of the log in a Duoryn program that a Rust server starts. It says itself where on
 * earth the machine is, and shows what the program writes. Skipped without the compiler (`FYRQO_DUORYN`), without Rust, and
 * where Duoryn has no program for the system. `e2e/duoryn-idioms.test.ts` has the same beside Bun.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn, hasRust } from './fixtures/duoryn-both.ts'

const FILES = {
  'src/routes/day/+server.ts': `import type { EndpointHandler } from 'fyrqo/router'
import { json } from 'fyrqo/server'
export const GET: EndpointHandler = (ctx) => {
  const day = new Date(Number(ctx.url.searchParams.get('at')))
  const read = [day.getFullYear(), day.getMonth(), day.getDate(), day.getHours(), day.getMinutes(), day.getTimezoneOffset()]
  day.setDate(day.getDate() + 180)
  console.log('day', read[2], 'of', { at: day.getTime() })
  return json([...read, day.getTime(), new Date(2026, 2, 8, 2, 30).getTime()])
}
`,
}
const TIMES = [0, 1_767_225_600_000, 1_772_955_000_000, 1_793_507_400_000]

describe.skipIf(!hasDuoryn || !hasRust)('a Duoryn program with a Rust server beside it', () => {
  const app = bothServers('duoryn-zones', FILES, 'rust')
  let both: Both
  beforeAll(async () => {
    both = await app.serve('zones', '', { TZ: 'America/St_Johns' })
  }, 900_000)
  afterAll(() => app.end())

  test('answers by itself', () => {
    expect(both.log).toMatch(/Duoryn answers .*GET \/day/)
  })
  test('knows the time zone, and its lines are in the log once', async () => {
    const answers: unknown[] = []
    for (const at of TIMES) answers.push(await got(both.duo, `/day?at=${at}`))
    for (const [i, at] of TIMES.entries())
      expect(answers[i]).toMatchObject({ body: (await got(both.alone, `/day?at=${at}`)).body })
    await Bun.sleep(100)
    const lines = both.written().duo.out.match(/^day \d+ of .*$/gm)
    expect(lines).toHaveLength(TIMES.length)
    expect(lines?.[0]).toMatch(/^day 31 of \{"at":\d+\}$/)
  })
})
