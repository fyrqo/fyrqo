/**
 * End-to-end: `logs()` and `requestId()` (`fixtures/duoryn-logs.ts`) in a server in Duoryn. The same is asked of the app on
 * Bun alone, and both logs say the same. Skipped without the compiler (`FYRQO_DUORYN`) and where Duoryn has no program for
 * the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'
import { ASKED, LOG_APPS, LOG_FILES, LOG_HOOKS } from './fixtures/duoryn-logs.ts'

const UUID = /[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}/g

/** The lines of a log, without what differs from one request or server to another. */
const plain = (log: string): string[] =>
  log
    .trim()
    .split('\n')
    .map((line) =>
      line
        .replace(/"(time|at)":"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z"/, '"$1":""')
        .replace(/"ms":\d+(\.\d)?,/, '"ms":0,')
        .replace(/ \d+(\.\d)?ms/, ' 0ms')
        .replace(/"runtime":"\w+"/, '"runtime":""')
        .replace(/,"stack":"(?:[^"\\]|\\.)*"/, '')
        .replace(/:\d+\/$/, '')
        .replaceAll(UUID, 'an id'),
    )

for (const [name, config] of Object.entries(LOG_APPS))
  describe.skipIf(!hasDuoryn)(`the log of a server in Duoryn: ${name}`, () => {
    let app: ReturnType<typeof bothServers>
    let both: Both
    const wrong: unknown[] = []
    beforeAll(async () => {
      const hooks = config.includes('requestId(') && LOG_HOOKS
      app = bothServers('duoryn-logs', { ...LOG_FILES, ...hooks })
      both = await app.serve('logs', config)
      for (const [path, init] of ASKED) {
        const [duo, alone] = [await got(both.duo, path, init), await got(both.alone, path, init)]
        for (const one of [duo, alone])
          for (const pair of one.headers)
            if (/^x-(request-id|trace)$/.test(pair[0])) pair[1] = pair[1].replace(UUID, 'an id')
        const said = [duo, alone].map((one) => JSON.stringify(one).replaceAll(UUID, 'an id'))
        if (said[0] !== said[1]) wrong.push({ path, duo, alone })
      }
      // The lines go through the process that started the program.
      await Bun.sleep(300)
    }, 600_000)
    afterAll(() => app?.end())

    test('only one route is the JavaScript\u2019s', () => {
      expect(both.log.split('JavaScript answers')[1] ?? '').toContain('/mine')
      expect(both.log).toContain('Duoryn answers')
    })
    test('the answers are the same', () => expect(wrong).toEqual([]))
    test('each request has one line, and it is the same', () => {
      const { alone, duo } = both.written()
      expect(plain(duo.out)).toEqual(plain(alone.out))
      const lines = name.startsWith('JSON') || name.startsWith('text')
      expect(plain(duo.out)).toHaveLength(lines ? ASKED.length + 1 : 1)
      if (name.startsWith('JSON'))
        expect(duo.out.split('"runtime":"duoryn"').length).toBeGreaterThan(ASKED.length / 2)
    })
    test('an error has its line', () => {
      const { alone, duo } = both.written()
      // Only JavaScript has a stack.
      const lines = (log: string): string[] => plain(log).filter((line) => !/^\s+at /.test(line))
      if (config.includes('logs(')) expect(lines(duo.err)).toEqual(lines(alone.err))
      else
        expect(lines(duo.err)).toEqual(
          lines(alone.err).map((line) => line.replace(' (request an id)', '')),
        )
    })
    if (config.includes('requestId'))
      test('the id of the header, of the app and of the log is one', async () => {
        const answer = await fetch(`${both.duo}/id`)
        const id = answer.headers.get(config.includes('X-Trace') ? 'x-trace' : 'x-request-id') ?? ''
        expect(id).toMatch(UUID)
        expect(await answer.json()).toEqual({ requestId: id })
        await Bun.sleep(200)
        if (config.includes('logs')) expect(both.written().duo.out).toContain(id)
      })
  })
