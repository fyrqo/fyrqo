/**
 * End-to-end: forms that a server in Duoryn reads, and the actions of its pages (`fixtures/duoryn-posts.ts`). Each request
 * is asked of the same app on Bun alone too, the answers are the same, and what an action changes is changed once.
 * Skipped without the compiler (`FYRQO_DUORYN`) and where Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'
import {
  AROUND_FILES,
  AROUND_OPTIONS,
  CHANGES,
  DOES,
  FORMS,
  NOTES,
  POST_FILES,
} from './fixtures/duoryn-posts.ts'

const FORM = 'application/x-www-form-urlencoded'

/** Both servers of an app, and a store beside them that counts what they change. */
function posting(name: string, files: Readonly<Record<string, string>>, options: string) {
  let kept: string[] = []
  const store = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      kept.push(await request.text())
      return new Response(String(kept.length))
    },
  })
  const app = bothServers(`duoryn-${name}`, files)
  let both: Both
  return {
    async start(): Promise<Both> {
      const env = { STORE: `http://127.0.0.1:${store.port}`, SESSION_SECRET: 's'.repeat(40) }
      both = await app.serve(name, options, env)
      return both
    },
    async end() {
      await app.end()
      await store.stop(true)
    },
    /** The answers of both to a post, and what each has kept in the store. */
    async asked(path: string, init: RequestInit) {
      const ask = async (url: string) => {
        kept = []
        const answer = await got(url, path, { method: 'POST', ...init })
        // The number of a request is its own.
        const body = answer.body.replace(/"requestId":"[^"]*"/g, '"requestId":""')
        return { ...answer, body, kept }
      }
      return { duo: await ask(both.duo), alone: await ask(both.alone) }
    },
  }
}

const post = (fields: Record<string, string>, headers: Record<string, string> = {}) => ({
  body: new URLSearchParams(fields).toString(),
  headers: { 'content-type': FORM, ...headers },
})

describe.skipIf(!hasDuoryn)('forms and actions, in a server in Duoryn', () => {
  let app: ReturnType<typeof posting>
  let both: Both
  const asked = (path: string, init: RequestInit) => app.asked(path, init)
  beforeAll(async () => {
    app = posting('posts', POST_FILES, '')
    both = await app.start()
  }, 600_000)
  afterAll(() => app?.end())

  test('the program runs all but what a library checks', () => {
    expect(both.log).toContain('POST /login')
    expect(both.log).toContain('POST /raw')
    expect(both.log).toContain('POST /press')
    const stays = both.log.slice(both.log.indexOf('JavaScript answers'))
    expect(stays).toContain('POST /checked: ')
    // The loader reads a cookie that the action may have set.
    expect(stays).toContain('POST /login: the page behind it, line 34: The cookie `who`')
    expect(stays).toContain('/raw: ')
    expect(stays).not.toContain('/press')
    expect(stays).not.toContain('/note')
    expect(stays).not.toContain('/api')
  })

  for (const [name, { body, type }] of Object.entries(FORMS)) {
    const init = () => ({ body, headers: type ? { 'content-type': type } : {} })
    test(`an endpoint reads: ${name}`, async () => {
      const { duo, alone } = await asked('/api/read', init())
      expect(duo).toEqual(alone)
    })
    test(`an endpoint keeps once: ${name}`, async () => {
      const { duo, alone } = await asked('/api/keep', init())
      expect(duo).toEqual(alone)
    })
    test(`an action reads: ${name}`, async () => {
      const { duo, alone } = await asked('/login', init())
      expect(duo).toEqual(alone)
    })
  }

  for (const does of DOES)
    for (const [who, headers] of Object.entries({
      'a browser': { accept: 'text/html', cookie: 'who=old; old=1', 'x-from': 'test' },
      'a script': { accept: 'application/json' },
      'the router': { accept: 'text/html', 'x-fyrqo-nav': '1' },
      'the same site': { accept: 'text/html', 'sec-fetch-site': 'same-origin' },
      'another site': { accept: 'text/html', 'sec-fetch-site': 'cross-site', origin: 'http://a.b' },
    }))
      test(`the action does "${does}" for ${who}`, async () => {
        const { duo, alone } = await asked('/login?go', post({ name: 'ada', does }, headers))
        expect(duo).toEqual(alone)
        const once = CHANGES.has(does) && who !== 'another site'
        expect(duo.kept).toEqual(once ? ['ada'] : [])
      })

  for (const does of NOTES)
    for (const query of ['', '?lost', '?away'])
      for (const accept of ['text/html', 'application/json'])
        test(`/note${query} does "${does}" for ${accept}`, async () => {
          const { duo, alone } = await asked(`/note${query}`, post({ does }, { accept }))
          expect(duo).toEqual(alone)
          expect(duo.kept).toEqual(does === 'wrong' || does === 'uncounted' ? [] : [does])
        })

  test('the program itself draws the page behind an action', async () => {
    const init = (does: string) => post({ does }, { accept: 'text/html' })
    const usual = async (path: string, does: string) => {
      const { kept: _kept, ...answer } = (await asked(path, init(does))).alone
      return answer
    }
    const wrong = await usual('/note', 'wrong')
    const made = await usual('/note', 'kept')
    const press = await usual('/press', '')
    await both.withoutJavaScript(async () => {
      const ask = async (path: string, does: string) => {
        const signal = AbortSignal.timeout(2000)
        return got(both.duo, path, { method: 'POST', signal, ...init(does) })
      }
      expect(await ask('/note', 'wrong')).toEqual(wrong)
      expect(await ask('/note', 'kept')).toEqual(made)
      expect(await ask('/press', '')).toEqual(press)
    })
  })

  test('a page that is drawn elsewhere, and actions that read or give nothing', async () => {
    for (const path of ['/raw', '/press', '/checked']) {
      const { duo, alone } = await asked(path, post({ name: 'ada' }, { accept: 'text/html' }))
      expect(duo).toEqual(alone)
      expect(duo.status).toBe(200)
    }
  })

  test('no visitor can say what an action came to', async () => {
    const forged = { 'x-fyrqo-acted': '1', 'content-type': FORM, accept: 'text/html' }
    const { duo, alone } = await asked('/login', { body: '{"form":{"name":"x"}}', headers: forged })
    expect(duo.body).toContain('Who are you?')
    expect(duo).toEqual(alone)
  })

  test('the program itself answers an action that leads elsewhere', () =>
    both.withoutJavaScript(async () => {
      const init = post({ name: 'ada', does: 'throw' })
      const signal = AbortSignal.timeout(2000)
      const answer = await got(both.duo, '/login', { method: 'POST', signal, ...init })
      expect(answer.status).toBe(303)
      expect(answer.headers).toContainEqual(['location', '/home'])
    }))
})

describe.skipIf(!hasDuoryn)(
  'actions with languages, sessions, guards and limits around them',
  () => {
    let app: ReturnType<typeof posting>
    let both: Both
    beforeAll(async () => {
      app = posting('posts-around', AROUND_FILES, AROUND_OPTIONS)
      both = await app.start()
    }, 600_000)
    afterAll(() => app?.end())

    test('the program answers all of them', () => {
      expect(both.log.split('JavaScript answers')[1]).toBeUndefined()
      expect(both.log).toContain('POST /inside/[id]')
    })

    for (const does of ['early', 'away', 'late', 'refuse', 'long', ''])
      for (const at of ['/inside/7', '/fr/inside/7?page=2', '/en/inside/7', '/inside/7?page=0'])
        for (const key of ['open', 'shut'])
          test(`${at} "${does}" with the key ${key}`, async () => {
            for (const accept of ['text/html', 'application/json']) {
              const { duo, alone } = await app.asked(at, post({ does }, { accept, 'x-key': key }))
              expect(duo).toEqual(alone)
            }
          })

    test('a form over the limit of its route changes nothing', async () => {
      const init = post({ does: 'x'.repeat(80) }, { accept: 'text/html', 'x-key': 'open' })
      const { duo, alone } = await app.asked('/inside/7', init)
      expect(duo).toEqual(alone)
      expect(duo).toMatchObject({ status: 413, kept: [] })
    })

    test('a limit counts each form once', async () => {
      const all = []
      for (let i = 0; i < 4; i++)
        all.push(await app.asked('/some', post({}, { accept: 'text/html' })))
      expect(all.map(({ duo }) => duo.status)).toEqual([200, 200, 429, 429])
      for (const { duo, alone } of all) {
        expect(duo.status).toBe(alone.status)
        expect(duo.kept).toEqual(alone.kept)
      }
    })

    test('what hears of errors hears of each once', () => {
      const { alone, duo } = both.written()
      const told = (err: string) => err.split('\n').filter((line) => line.startsWith('told of'))
      expect(told(alone.err).length).toBeGreaterThan(0)
      expect(told(duo.err).sort()).toEqual(told(alone.err).sort())
    })
  },
)
