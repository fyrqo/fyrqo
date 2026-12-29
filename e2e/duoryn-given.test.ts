/**
 * End-to-end: functions of the app's `.duo` files that take and give records, enums and values that may be missing
 * (`fixtures/duoryn-given.ts`), in a server in Duoryn. Each request is asked of the same app on Bun alone too, where the
 * function runs as WebAssembly, and the answers are the same. Skipped without the compiler (`FYRQO_DUORYN`) and where
 * Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'
import { GIVEN_ERRORS, GIVEN_FILES, GIVEN_PATHS, GIVEN_STAYS } from './fixtures/duoryn-given.ts'

describe.skipIf(!hasDuoryn)('records for `.duo` functions, in a server in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both
  beforeAll(async () => {
    app = bothServers('duoryn-given', GIVEN_FILES)
    both = await app.serve('given', '')
  }, 600_000)
  afterAll(() => app?.end())

  test('the program answers all routes but those with a type that it has no form for', () => {
    const lines = both.log.split('JavaScript answers')[1]?.split('\n') ?? []
    const stays = lines.flatMap(
      (line) =>
        /^ {2}(\/[\w/]*): line \d+: This function of `duo:lib\/others`/.exec(line)?.slice(1) ?? [],
    )
    expect(stays).toEqual(GIVEN_STAYS)
    expect(lines.filter((line) => line.startsWith('  /'))).toHaveLength(stays.length)
  })

  for (const path of [...GIVEN_PATHS, ...GIVEN_ERRORS, ...GIVEN_STAYS])
    test(path, async () => {
      const [duo, alone] = [await got(both.duo, path), await got(both.alone, path)]
      expect(duo).toEqual(alone)
      expect(duo.status === 500).toBe(GIVEN_ERRORS.includes(path))
    })

  test('one that stops at a mistake ends its request alone', async () => {
    const path = '/api/checked?n=-1&price=1'
    for (const url of [both.duo, both.alone]) {
      expect((await got(url, path)).status).toBe(500)
      expect((await got(url, '/api/next/Open')).status).toBe(200)
    }
  })

  test('the program itself calls them', () =>
    both.withoutJavaScript(async () => {
      for (const path of GIVEN_PATHS) {
        const answer = await got(both.duo, path, { signal: AbortSignal.timeout(2000) })
        expect([path, answer.status]).toEqual([path, answer.status < 500 ? answer.status : 200])
      }
    }))
})
