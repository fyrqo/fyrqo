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
  CODINGS,
  CREDENTIALS,
  GUARD_ASKS,
  GUARD_FILES,
  HEADER_ASKS,
  HEADER_RULES,
  INIT_FILES,
  ORIGINS,
  PACK_FILES,
  PACK_PATHS,
  RULE_ASKS,
  RULE_FILES,
  RULES,
  SAID_FILES,
  SAID_PATHS,
  TAG_FILES,
  TAG_PATHS,
  VERSION_FILES,
  VERSION_PATHS,
  VERSIONS,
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

describe.skipIf(!hasDuoryn)('an app with `etag()`, in a server in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both
  beforeAll(async () => {
    app = bothServers('duoryn-tags', TAG_FILES)
    both = await app.serve('tags', 'plugins: [etag()],')
  }, 600_000)
  afterAll(() => app?.end())

  test('the program answers all routes', () => expect(both.log).not.toContain('JavaScript answers'))

  for (const path of TAG_PATHS)
    test(`${path}: the same tag, and a 304 for who has it`, async () => {
      const tag = (await got(both.alone, path)).headers.find(([name]) => name === 'etag')?.[1]
      const known = [undefined, '"other"', '*', ...(tag ? [tag, `"x", ${tag}`, tag.slice(2)] : [])]
      for (const method of ['GET', 'HEAD', 'POST'])
        for (const one of known) {
          const init = { method, headers: one ? { 'if-none-match': one } : {} }
          const { headers, ...duo } = await got(both.duo, path, init)
          const same = headers.filter(([name]) => method !== 'HEAD' || name !== 'content-length')
          expect({ ...duo, headers: same, one }).toEqual({
            ...(await got(both.alone, path, init)),
            one,
          })
        }
    })
})

describe.skipIf(!hasDuoryn)('an app with `compression()`, in a server in Duoryn', () => {
  const token = 'a-token-of-the-profile'
  let app: ReturnType<typeof bothServers>
  let both: Both
  beforeAll(async () => {
    app = bothServers('duoryn-packs', PACK_FILES)
    const options = 'plugins: [compression(), etag(), profile()],'
    both = await app.serve('packs', options, { FYRQO_PROFILE_TOKEN: token })
  }, 600_000)
  afterAll(() => app?.end())

  /** Each server compresses in its own way, so the length may differ. The two builds have files of their own dates. */
  const OWN = ['content-length', 'transfer-encoding', 'last-modified']
  const asked = async (url: string, path: string, init: RequestInit) => {
    const { headers, ...answer } = await got(url, path, init)
    return { ...answer, headers: headers.filter(([name]) => !OWN.includes(name)) }
  }

  test('the program answers all routes', () => expect(both.log).not.toContain('JavaScript answers'))

  for (const path of PACK_PATHS)
    test(`${path}: compressed when Bun does it, and the same text in it`, async () => {
      const tag = (await got(both.alone, path)).headers.find(([name]) => name === 'etag')?.[1]
      const more: Record<string, string>[] = [
        {},
        { 'cache-control': 'no-transform' },
        ...(tag ? [{ 'if-none-match': tag }] : []),
      ]
      for (const method of ['GET', 'HEAD', 'POST'])
        for (const coding of CODINGS)
          for (const extra of more) {
            const init = { method, headers: { 'accept-encoding': coding, ...extra } }
            const about = { method, coding, extra }
            expect({ ...(await asked(both.duo, path, init)), ...about }).toEqual({
              ...(await asked(both.alone, path, init)),
              ...about,
            })
          }
    })

  test('a file that the visitor has already', async () => {
    for (const path of ['/long.txt', '/short.txt', '/long.bin'])
      for (const method of ['GET', 'HEAD'])
        for (const coding of CODINGS) {
          const [alone, duo] = await Promise.all(
            [both.alone, both.duo].map(async (url) => {
              const date = (await fetch(url + path)).headers.get('last-modified') ?? ''
              const headers = { 'accept-encoding': coding, 'if-modified-since': date }
              return asked(url, path, { method, headers })
            }),
          )
          expect(alone?.status).toBe(304)
          expect({ path, method, coding, ...duo }).toEqual({ path, method, coding, ...alone })
        }
  })

  test('what it sends is smaller, and the program has made it', () =>
    both.withoutJavaScript(async () => {
      for (const path of ['/long', '/words', '/text', '/drawing'])
        for (const coding of ['br', 'gzip']) {
          const init = { headers: { 'accept-encoding': coding }, decompress: false }
          const answer = await fetch(both.duo + path, init)
          expect([path, answer.headers.get('content-encoding')]).toEqual([path, coding])
          expect((await answer.arrayBuffer()).byteLength).toBeLessThan(400)
        }
    }))

  test('who has the token of `profile()` is told the times, and nobody else', async () => {
    for (const url of [both.alone, both.duo])
      for (const path of ['/short', '/words'])
        for (const [authorization, told] of [
          [`Bearer ${token}`, true],
          [`Bearer ${token}x`, false],
          ['', false],
        ] satisfies [string, boolean][]) {
          const answer = await fetch(url + path, { headers: { authorization } })
          expect([url, path, answer.headers.has('server-timing')]).toEqual([url, path, told])
        }
  })
})

describe.skipIf(!hasDuoryn)('an app with `api.version`, in a server in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  const both: Both[] = []
  beforeAll(async () => {
    app = bothServers('duoryn-versions', VERSION_FILES)
    const ruled = `rules: { '/api/ruled': { headers: { 'x-ruled': 'yes' } } }, plugins: [etag()],`
    for (const [as, version] of [
      ['named', ''],
      ['usual', "default: '2',"],
    ])
      both.push(
        await app.serve(
          `versions-${as}`,
          `api: { version: { header: 'Api-Version', path: '/api/v{version}', ${version} } }, ${ruled}`,
        ),
      )
  }, 600_000)
  afterAll(() => app?.end())

  test('the program answers all routes', () => {
    for (const { log } of both) expect(log).not.toContain('JavaScript answers')
  })

  for (const path of VERSION_PATHS)
    test(`${path}: the same version of it`, async () => {
      for (const { alone, duo } of both)
        for (const method of ['GET', 'POST'])
          for (const version of VERSIONS) {
            const init = { method, headers: version ? { 'api-version': version } : {} }
            expect({ ...(await got(duo, path, init)), version, method }).toEqual({
              ...(await got(alone, path, init)),
              version,
              method,
            })
          }
    })

  test('the program itself answers for a version', async () => {
    const [named] = both
    if (!named) throw new Error('no app')
    await named.withoutJavaScript(async () => {
      const init = { headers: { 'api-version': '2' } }
      const { body, headers } = await got(named.duo, '/api/users/7', init)
      expect(JSON.parse(body)).toEqual({ at: 'v2 users', path: '/api/users/7', id: '7' })
      expect(headers).toContainEqual(['vary', 'Api-Version'])
    })
  })
})

describe.skipIf(!hasDuoryn)('what `route()` says of a method, in a server in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both
  beforeAll(async () => {
    app = bothServers('duoryn-said', SAID_FILES)
    both = await app.serve(
      'said',
      `api: {
        securityCheck: 'enforce',
        security: {
          bearer: { type: 'http', scheme: 'Bearer' },
          basic: { type: 'http', scheme: 'basic' },
          key: { type: 'apiKey', in: 'header', name: 'X-Key' },
          query: { type: 'apiKey', in: 'query', name: 'key' },
          cookie: { type: 'apiKey', in: 'cookie', name: 'key' },
          login: { type: 'openIdConnect', openIdConnectUrl: 'https://login.example.com' },
          wire: { type: 'mutualTLS' },
        },
        defaultSecurity: ['basic'],
      },
      headers: { '/ruled': { Deprecation: 'of the config', Sunset: null } },`,
    )
  }, 600_000)
  afterAll(() => app?.end())

  test('the program answers all routes', () => expect(both.log).not.toContain('JavaScript answers'))

  for (const path of SAID_PATHS)
    test(`${path}: the same requests get through, with the same headers`, async () => {
      const seen = new Set<number>()
      for (const method of ['GET', 'POST', 'PUT'])
        for (const [headers, query] of CREDENTIALS) {
          const init = { method, headers }
          const about = { method, sent: headers, query }
          const alone = await got(both.alone, path + query, init)
          seen.add(alone.status)
          expect({ ...(await got(both.duo, path + query, init)), ...about }).toEqual({
            ...alone,
            ...about,
          })
        }
      if (/asks|plain/.test(path) && !path.endsWith('wire')) expect(seen).toContain(401)
      expect(seen).toContain(200)
    })

  test('the program itself answers who has a credential, and nobody else', () =>
    both.withoutJavaScript(async () => {
      const ask = async (path: string, headers: Record<string, string> = {}) => {
        const signal = AbortSignal.timeout(300)
        return fetch(both.duo + path, { headers, signal }).then(
          ({ status }) => status,
          () => 'waits for the JavaScript',
        )
      }
      expect(await ask('/asks/bearer', { authorization: 'Bearer abc' })).toBe(200)
      expect(await ask('/asks/key', { 'x-key': 'k' })).toBe(200)
      expect(await ask('/asks/bearer', { 'x-key': 'k' })).toBe('waits for the JavaScript')
      expect(await ask('/late')).toBe(200)
    }))
})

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
