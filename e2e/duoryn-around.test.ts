/**
 * End-to-end: a server in Duoryn does itself what the config says of some addresses (`fixtures/duoryn-around.ts`), and
 * gives the answers of Bun. Skipped without the compiler (`FYRQO_DUORYN`) and where Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  AROUND_FILES,
  GUARD_ASKS,
  GUARD_FILES,
  HEADER_ASKS,
  HEADER_RULES,
  INIT_FILES,
  ORIGINS,
  RULE_ASKS,
  RULE_FILES,
  RULES,
} from './fixtures/duoryn-around.ts'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'

describe.skipIf(!hasDuoryn)('header rules of the config, in a server in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both
  beforeAll(async () => {
    app = bothServers('duoryn-around', AROUND_FILES)
    both = await app.serve('headers', HEADER_RULES)
  }, 600_000)
  afterAll(() => app?.end())

  test('the build says which routes the JavaScript keeps, and why', () => {
    const kept = both.log.split('\n').filter((line) => / {2}\S*\/\S*: /.test(line))
    expect(kept.join('\n')).toContain(
      'the rule for `/other/one` holds for some of its addresses only',
    )
    expect(kept.join('\n')).toContain('a header rule for `cache-control`')
  })

  for (const [path, init] of HEADER_ASKS)
    test(`${init?.method ?? 'GET'} ${path}`, async () => {
      const { headers, ...duo } = await got(both.duo, path, init)
      // What Bun leaves out for a HEAD, the program says: how long the body would be.
      const same = headers.filter(([name]) => init?.method !== 'HEAD' || name !== 'content-length')
      expect({ ...duo, headers: same }).toEqual(await got(both.alone, path, init))
    })

  test('the program sets and takes them away itself', () =>
    both.withoutJavaScript(async () => {
      const signal = AbortSignal.timeout(2000)
      const docs = await got(both.duo, '/docs', { signal })
      expect(Object.fromEntries(docs.headers)).toMatchObject({
        'x-all': 'yes',
        'x-docs': 'one, two',
        'x-own': 'endpoint',
        'x-turn': 'first',
      })
      expect(Object.fromEntries(docs.headers)).not.toHaveProperty('x-secret')
      const under = await got(both.duo, '/docs/tea', { signal })
      expect(Object.fromEntries(under.headers)).toMatchObject({ 'x-turn': 'second' })
      expect((await got(both.duo, '/docs/deep/page', { signal })).status).toBe(200)
    }))
})

describe.skipIf(!hasDuoryn)(
  'rules of paths, layouts, routes and methods, in a server in Duoryn',
  () => {
    let app: ReturnType<typeof bothServers>
    let both: Both
    beforeAll(async () => {
      app = bothServers('duoryn-rules', RULE_FILES)
      both = await app.serve('rules', RULES)
    }, 600_000)
    afterAll(() => app?.end())

    test('only what the JavaScript counts or keeps stays there', () => {
      const kept = both.log.split('\n').filter((line) => / {2}\S*\/\S*: /.test(line))
      expect(kept.map((line) => line.trim()).sort()).toEqual([
        '/ahead: a schema of it has no check in Duoryn',
        '/counted: it exports `rateLimit`',
      ])
    })

    for (const origin of ORIGINS)
      for (const [path, init] of RULE_ASKS)
        test(`${init?.method ?? 'GET'} ${path} from ${origin || 'the same site'}`, async () => {
          const asked = {
            ...init,
            headers: { ...init?.headers, ...(origin ? { origin } : {}) },
          }
          const { headers, ...duo } = await got(both.duo, path, asked)
          const same = headers.filter(
            ([name]) => init?.method !== 'HEAD' || name !== 'content-length',
          )
          expect({ ...duo, headers: same }).toEqual(await got(both.alone, path, asked))
        })

    test('the program follows them itself', () =>
      both.withoutJavaScript(async () => {
        const [origin = ''] = ORIGINS
        const init = { headers: { origin }, signal: AbortSignal.timeout(2000) }
        const { headers } = await got(both.duo, '/api/things', init)
        expect(Object.fromEntries(headers)).toMatchObject({
          'access-control-allow-origin': origin,
          'cache-control': 'public, max-age=60',
        })
      }))
  },
)

describe.skipIf(!hasDuoryn)(
  'guards and hooks of layouts, pages and endpoints, in a server in Duoryn',
  () => {
    let app: ReturnType<typeof bothServers>
    let both: Both
    beforeAll(async () => {
      app = bothServers('duoryn-guards', GUARD_FILES)
      both = await app.serve('guards', '')
    }, 600_000)
    afterAll(() => app?.end())

    test('only the route whose guard has no form stays in the JavaScript', () => {
      const kept = both.log.split('\n').filter((line) => / {2}\S*\/\S*: /.test(line))
      expect(kept.map((line) => line.trim().replace(/: .*/, ''))).toEqual(['/session'])
    })

    for (const [path, init] of GUARD_ASKS)
      test(`${init.method ?? 'GET'} ${path} ${String(init.body ?? '')} with ${JSON.stringify(init.headers)}`, async () => {
        const { headers, ...duo } = await got(both.duo, path, init)
        const same = headers.filter(([name]) => init.method !== 'HEAD' || name !== 'content-length')
        expect({ ...duo, headers: same }).toEqual(await got(both.alone, path, init))
      })

    test('the program lets visitors in itself, and nobody else', () =>
      both.withoutJavaScript(async () => {
        const ask = (path: string, who?: string): Promise<number | string> =>
          got(both.duo, path, {
            headers: who ? { 'x-who': who } : {},
            signal: AbortSignal.timeout(2000),
          }).then(
            ({ status }) => status,
            () => 'waits for the JavaScript',
          )
        const paths = ['/open', '/members', '/members/list', '/members/admin', '/waits']
        expect(await Promise.all(paths.map((path) => ask(path, 'ada')))).toEqual(
          paths.map(() => 200),
        )
        const refused = [ask('/members'), ask('/members/list'), ask('/members/admin', 'bob')]
        expect(await Promise.all(refused)).toEqual(refused.map(() => 'waits for the JavaScript'))
      }))
  },
)

describe.skipIf(!hasDuoryn)('an app with `init`, in a server in Duoryn', () => {
  const app = hasDuoryn ? bothServers('duoryn-init', INIT_FILES) : undefined
  afterAll(() => app?.end())

  test('nothing answers before it has run, and then the program does', async () => {
    const gate = join(tmpdir(), `duoryn-init-${process.pid}`)
    const both = await app?.serve('init', '', { INIT_GATE: gate })
    if (!both) throw new Error('no app')
    expect(both.log).not.toContain('JavaScript answers')
    const early = [both.duo, both.alone].map((url) => got(url, '/plain'))
    // Both wait for the first run of `init`.
    expect(await Promise.race([...early, Bun.sleep(300).then(() => 'none')])).toBe('none')
    writeFileSync(gate, '')
    const alone = got(both.alone, '/plain')
    for (const answer of await Promise.all(early)) expect(answer).toEqual(await alone)
    expect((await alone).status).toBe(200)
    await both.withoutJavaScript(async () => {
      const answer = await got(both.duo, '/plain', { signal: AbortSignal.timeout(2000) })
      expect(answer).toEqual(await alone)
    })
    rmSync(gate)
  }, 120_000)

  test('one that fails keeps the program from answering', async () => {
    const both = await app?.serve('failing', '', { INIT_FAILS: '1' })
    if (!both) throw new Error('no app')
    const [duo, alone] = await Promise.all([both.duo, both.alone].map((url) => got(url, '/plain')))
    expect(duo?.status).toBe(503)
    expect(duo?.status).toBe(alone?.status)
  }, 120_000)
})
