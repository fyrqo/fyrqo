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
  ELEMENT_CONFIG,
  ELEMENT_FILES,
  GUARD_ASKS,
  GUARD_FILES,
  HEADER_ASKS,
  HEADER_RULES,
  INIT_FILES,
  MADE,
  MADE_FILES,
  MADE_PATHS,
  ORIGINS,
  PACK_FILES,
  PACK_PATHS,
  PUBLIC_CONFIG,
  PUBLIC_FILES,
  RULE_ASKS,
  RULE_FILES,
  RULES,
  SAID_FILES,
  SAID_PATHS,
  SOUND_ASKS,
  SOUND_FILES,
  TAG_FILES,
  TAG_PATHS,
  USUAL_ENV,
  USUAL_FILES,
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

describe.skipIf(!hasDuoryn)('an app with `api.validateResponses`, in a server in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both
  beforeAll(async () => {
    app = bothServers('duoryn-sound', SOUND_FILES)
    both = await app.serve('sound', 'api: { validateResponses: true },')
  }, 600_000)
  afterAll(() => app?.end())

  test('JavaScript keeps only the answer that a library checks', () => {
    const kept = both.log.split('\n').filter((line) => / {2}\S*\/\S*: /.test(line))
    expect(kept.map((line) => line.trim().split(':')[0])).toEqual(['/api/rule'])
  })

  for (const [path, init] of SOUND_ASKS)
    test(`${init.method ?? 'GET'} ${path} ${String(init.body ?? '')}`, async () => {
      const { headers, ...duo } = await got(both.duo, path, init)
      const same = headers.filter(([name]) => init.method !== 'HEAD' || name !== 'content-length')
      expect({ ...duo, headers: same }).toEqual(await got(both.alone, path, init))
    })

  test('the program itself says what is wrong', () =>
    both.withoutJavaScript(async () => {
      const seen = await Promise.all(
        [1, 2, 4, 6, 7].map(async (id) => (await got(both.duo, `/api/things/${id}`)).status),
      )
      expect(seen).toEqual([200, 500, 500, 500, 500])
    }))
})

describe.skipIf(!hasDuoryn)('an app with custom elements, in a server in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  afterAll(() => app?.end())

  for (const more of [
    '',
    "app: { navigation: 'client' }, css: { split: 'layout' },",
    'security: { sri: true }, css: { split: true }, inlineCssLimit: 0,',
  ])
    test(`the program draws the pages ${more}`, async () => {
      app ??= bothServers('duoryn-elements', ELEMENT_FILES)
      const name = more.replaceAll(/\W/g, '')
      const both = await app.serve(`elements${name}`, `${ELEMENT_CONFIG} ${more}`)
      const paths = ['/', '/?q=%3Ctea%3E', '/both', '/things/1', '/plain']
      const alone = await Promise.all(paths.map((path) => got(both.alone, path)))
      expect(alone.map(({ body }) => body.includes('data-e="Elements"'))).toEqual([
        true,
        true,
        true,
        true,
        false,
      ])
      await both.withoutJavaScript(async () => {
        expect(await Promise.all(paths.map((path) => got(both.duo, path)))).toEqual(alone)
      })
    }, 120_000)
})

describe.skipIf(!hasDuoryn)('what apps do beside their own logic, in a server in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  afterAll(() => app?.end())

  for (const more of ['', "plugins: [securityHeaders({ preset: 'strict' })], app: { lang: 'de' },"])
    test(`the program does the same ${more}`, async () => {
      app ??= bothServers('duoryn-usual', USUAL_FILES)
      const both = await app.serve(`usual${more.length}`, more, USUAL_ENV)
      const paths = ['/', '/api/index', '/api/lists', '/api/lists?n=0', '/api/lists?n=7']
      const alone = await Promise.all(paths.map((path) => got(both.alone, path)))
      expect(alone[0]?.body).toContain('Tea &amp; more here')
      expect(alone[2]?.body).toContain(`{"lang":"${more ? 'de' : 'en'}"`)
      await both.withoutJavaScript(async () => {
        expect(await Promise.all(paths.map((path) => got(both.duo, path)))).toEqual(alone)
      })
    }, 120_000)
})

describe.skipIf(!hasDuoryn)('an app with public variables, in a server in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both
  beforeAll(async () => {
    app = bothServers('duoryn-public', PUBLIC_FILES)
    both = await app.serve('public', PUBLIC_CONFIG)
  }, 600_000)
  afterAll(() => app?.end())

  test('their values are part of the program', async () => {
    for (const path of ['/', '/api/config', '/api/secret'])
      expect(await got(both.duo, path), path).toEqual(await got(both.alone, path))
    await both.withoutJavaScript(async () => {
      expect((await got(both.duo, '/')).body).toContain('Rehearsal')
      expect((await got(both.duo, '/api/config')).body).toContain('"CHAIN":97')
    })
  })
})

describe.skipIf(!hasDuoryn)('pages that the build has made, in a server in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both
  beforeAll(async () => {
    app = bothServers('duoryn-made', MADE_FILES)
    both = await app.serve(
      'made',
      "headers: { '/docs/*': { 'x-docs': 'yes' }, '/about': { 'x-about': 'yes' } },",
    )
  }, 600_000)
  afterAll(() => app?.end())

  /** The files of two builds have dates of their own, and tags made of them. */
  const asked = async (url: string, path: string, init: RequestInit) => {
    const { headers, ...rest } = await got(url, path, init)
    const dated = [
      'last-modified',
      'etag',
      ...(init.method === 'HEAD' ? ['content-length', 'transfer-encoding'] : []),
    ]
    return {
      ...rest,
      headers: headers
        .map(([name, value]) => [name, dated.includes(name) ? '' : value])
        .filter(([name]) => init.method !== 'HEAD' || !dated.slice(2).includes(name ?? '')),
    }
  }

  test('JavaScript keeps only the routes with addresses that the build did not make', () => {
    const kept = both.log.split('\n').filter((line) => / {2}\S*\/\S*: /.test(line))
    expect(kept.map((line) => line.trim().split(':')[0]).sort()).toEqual([
      '/docs/[...slug]',
      '/plain',
    ])
  })

  for (const path of MADE_PATHS)
    test(`${path}: the same answer`, async () => {
      const asks: RequestInit[] = [
        {},
        { method: 'HEAD' },
        { method: 'POST' },
        { headers: { range: 'bytes=0-3' } },
        { headers: { cookie: 'a=1', 'accept-language': 'de' } },
        { headers: { 'if-none-match': '*' } },
        { headers: { 'if-modified-since': new Date(Date.now() + 1000).toUTCString() } },
      ]
      for (const init of asks)
        expect({ init, ...(await asked(both.duo, path, init)) }).toEqual({
          init,
          ...(await asked(both.alone, path, init)),
        })
    })

  test('the program sends them itself, and says when a visitor has one already', () =>
    both.withoutJavaScript(async () => {
      for (const path of MADE) {
        const { status, headers } = await got(both.duo, path)
        const date = headers.find(([name]) => name === 'last-modified')?.[1] ?? ''
        const again = await got(both.duo, path, { headers: { 'if-modified-since': date } })
        expect([path, status, again.status, again.body]).toEqual([path, 200, 304, ''])
      }
    }))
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

  test('a file is compressed once beside the program, which sends that copy from then on', async () => {
    const texts = new Map<string, string>()
    const asks = ['/long.txt', '/made'].flatMap((path) =>
      ['br', 'gzip'].map((coding) => ({ path, init: { headers: { 'accept-encoding': coding } } })),
    )
    for (const { path, init } of asks) texts.set(path, (await got(both.duo, path, init)).body)
    await Bun.sleep(300)
    await both.withoutJavaScript(async () => {
      for (const { path, init } of asks) {
        const answer = await fetch(both.duo + path, init)
        expect(answer.headers.get('content-encoding')).toBe(init.headers['accept-encoding'])
        expect(answer.headers.get('vary')).toBe('accept-encoding')
        expect(await answer.text()).toBe(texts.get(path) ?? '')
        const small = await fetch(both.duo + path, { ...init, decompress: false })
        expect((await small.arrayBuffer()).byteLength).toBeLessThan(400)
      }
    })
  })

  test('a file that is replaced is sent as it is now', async () => {
    const init = { headers: { 'accept-encoding': 'br' } }
    for (const line of ['another line\n', 'and one more\n']) {
      writeFileSync(join(both.build, 'client/long.txt'), line.repeat(100))
      for (let i = 0; i < 3; i++)
        expect((await got(both.duo, '/long.txt', init)).body).toBe(line.repeat(100))
      await Bun.sleep(300)
      expect((await got(both.duo, '/long.txt', init)).body).toBe(line.repeat(100))
    }
  })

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
