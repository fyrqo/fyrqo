/**
 * `fyrqo dev --runtime duoryn` and `--runtime rust` (RFC 0049): the compiled server answers as the dev server on Bun does,
 * and the JavaScript from each save until the next one is made.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { linkFyrqo, projects, TSCONFIG } from '../../packages/fyrqo/test/cli/fixtures/app.ts'
import { freePort } from '../../scripts/local-server.ts'
import { got } from './duoryn-both.ts'

const cli = resolve(import.meta.dir, '../../packages/fyrqo/bin/fyrqo.ts')

const endpoint = (
  word: string,
): string => `import { type EndpointHandler, error, json } from 'fyrqo/server'
export const GET: EndpointHandler = ({ url }) => {
  if (url.searchParams.has('no')) throw error(404, 'Not here')
  if (url.searchParams.has('fail')) throw new Error('It broke')
  return json({ word: '${word}', q: url.searchParams.get('q'), dev: import.meta.env.DEV })
}
export const POST: EndpointHandler = async ({ request }) => json({ got: await request.text() }, { status: 201 })
`
const PAGE = `import type { PageProps } from 'fyrqo'
import type { RequestContext } from 'fyrqo/server'
export const loader = ({ url }: RequestContext<'/'>) => ({ who: url.searchParams.get('who') ?? 'nobody' })
export const head = { title: 'Shop' }
export default ({ data }: PageProps<'/'>) => <h1 class="big">Hello {data.who}</h1>
`

/** The seconds that anything may take. */
const MOST = 280

/** One dev server, and what it has said. */
function serve(root: string, runtime: string) {
  const port = freePort()
  const child = Bun.spawn(
    [process.execPath, cli, 'dev', '--runtime', runtime, '--port', String(port), '--strict-port'],
    { cwd: root, stdout: 'pipe', stderr: 'pipe', env: { ...process.env, SHOP_NAME: 'corner' } },
  )
  let said = ''
  for (const stream of [child.stdout, child.stderr])
    void (async () => {
      for await (const part of stream) said += new TextDecoder().decode(part)
    })()
  return {
    url: `http://localhost:${port}`,
    child,
    said: () => said,
    /** Waits until it has said `text` so many times. */
    async says(text: string, times = 1): Promise<void> {
      for (let i = 0; said.split(text).length <= times; i++) {
        if (i > 20 * MOST || child.exitCode !== null)
          throw new Error(`It never said "${text}":\n${said}`)
        await Bun.sleep(50)
      }
    },
  }
}

const JSON_BODY = { 'content-type': 'application/json' }

/** The processes that `pid` has started, and theirs. */
const below = (pid: number): number[] =>
  readdirSync(`/proc/${pid}/task`)
    .flatMap((task) => readFileSync(`/proc/${pid}/task/${task}/children`, 'utf8').trim().split(' '))
    .filter(Boolean)
    .flatMap((child) => [Number(child), ...below(Number(child))])

const isThere = (pid: number): boolean => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

/** The tests of one runtime. `wait`: how long it may take to compile, in seconds. */
export function devTests(runtime: 'duoryn' | 'rust', wait: number): void {
  const { create, remove } = projects()
  const own = runtime === 'rust' ? 'Rust' : 'Duoryn'
  const ready = `the server in ${own} answers`
  const time = wait * 1000
  // The program says when the JavaScript has answered, a Rust server does not.
  const left = runtime === 'rust' ? 'rust' : 'bun'
  let root = ''
  let bun: ReturnType<typeof serve>
  let duo: ReturnType<typeof serve>
  /** What a visitor gets, and who has answered. How long it took is said in both. */
  const asked = async (path: string, init?: RequestInit, { url } = duo) => {
    const { headers, ...rest } = await got(url, path, init)
    const told = new Map(headers)
    const [by, timed] = ['x-fyrqo-runtime', 'server-timing'].map((name) => {
      const value = told.get(name)
      told.delete(name)
      return value
    })
    return { by, timed: timed !== undefined, ...rest, headers: [...told] }
  }

  beforeAll(async () => {
    root = create({
      'package.json': '{"name":"shop","private":true,"type":"module"}',
      'tsconfig.json': JSON.stringify({
        ...JSON.parse(TSCONFIG),
        include: ['src', '.fyrqo/types'],
      }),
      'fyrqo.config.ts':
        "import { defineConfig } from 'fyrqo/config'\nimport { sessions } from 'fyrqo/plugins'\nexport default defineConfig({ dev: { targets: [] }, plugins: [sessions()] })\n",
      'src/app.css': '.big { color: red }\n',
      'src/routes/+page.tsx': PAGE,
      'src/routes/api/word/+server.ts': endpoint('one'),
      'src/routes/api/name/+server.ts':
        "import { type EndpointHandler, json } from 'fyrqo/server'\nexport const GET: EndpointHandler = ({ platform }) => json({ name: String(platform.env.SHOP_NAME) })\n",
      'src/routes/api/variable/+server.ts':
        "import { type EndpointHandler, json } from 'fyrqo/server'\nexport const GET: EndpointHandler = () => json({ name: process.env.SHOP_NAME ?? null })\n",
      'src/env.d.ts':
        "declare module 'fyrqo/router' { interface SessionData { user: string } }\nexport {}\n",
      'src/routes/api/me/+server.ts':
        "import { type EndpointHandler, json } from 'fyrqo/server'\nexport const GET: EndpointHandler = ({ session }) => json({ user: session.get('user') ?? null })\n",
      'src/routes/api/in/+server.ts':
        "import { type EndpointHandler, json } from 'fyrqo/server'\nexport const POST: EndpointHandler = ({ session }) => { session.set('user', 'ada'); return json({ in: true }) }\n",
      // The JavaScript of the dev server answers this one.
      'src/routes/api/stays/+server.ts':
        "import { type EndpointHandler, json } from 'fyrqo/server'\nconst kept = new WeakMap<object, number>()\nexport const GET: EndpointHandler = (ctx) => { kept.set(ctx, 1); return json({ kept: kept.get(ctx) }) }\n",
      'public/robots.txt': 'User-agent: *\n',
    })
    linkFyrqo(root, { typescript: true })
    ;[bun, duo] = [serve(root, 'ts'), serve(root, runtime)]
    await Promise.all([bun.says('ready at'), duo.says(ready)])
  }, time)

  afterAll(async () => {
    for (const { child } of [bun, duo]) child?.kill()
    await Promise.all([bun?.child.exited, duo?.child.exited])
    remove()
  })

  for (const [path, init, by] of [
    ['/', {}, runtime],
    ['/?who=%3Cb%3E', {}, runtime],
    ['/api/word?q=a%20b', {}, runtime],
    ['/api/word?no', {}, runtime],
    [
      '/api/word',
      { method: 'POST', body: JSON.stringify('é'.repeat(100_000)), headers: JSON_BODY },
      runtime,
    ],
    ['/api/word?fail', {}, undefined],
    ['/', { method: 'HEAD' }, runtime],
    ['/api/word', { method: 'POST', body: 'plain' }, left],
    ['/api/word', { method: 'DELETE' }, left],
    ['/api/name', {}, left],
    ['/api/variable', {}, runtime],
    ['/api/stays', {}, left],
    ['/nowhere', {}, left],
    ['/robots.txt', {}, undefined],
  ] satisfies [string, RequestInit, string | undefined][])
    test(`${init.method ?? 'GET'} ${path} is as on Bun`, async () => {
      const { by: who, ...answer } = await asked(path, init)
      const { by: _, ...expected } = await asked(path, init, bun)
      expect(answer).toEqual(expected)
      expect(who).toBe(by)
    })

  test('a visitor stays signed in, whoever answers', async () => {
    const { headers } = await fetch(`${duo.url}/api/in`, { method: 'POST' })
    const cookie = headers.getSetCookie()[0]?.split(';')[0] ?? ''
    expect(cookie).toStartWith('fyrqo-session=')
    expect(await asked('/api/me', { headers: { cookie } })).toMatchObject({
      by: runtime,
      body: expect.stringContaining('ada'),
    })
    // The program asks the JavaScript about an endpoint that a browser opens.
    const opened = await asked('/api/me', { headers: { cookie, accept: 'text/html' } })
    expect(opened).toMatchObject({ by: left, body: expect.stringContaining('ada') })
  })

  test('it says what stays JavaScript', async () => {
    await duo.says('stays JavaScript: ')
    expect(duo.said()).toContain(`on ${own}`)
  })

  test(
    'a save is answered at once, and by the program soon after',
    async () => {
      writeFileSync(join(root, 'src/routes/api/word/+server.ts'), endpoint('two'))
      for (let i = 0; !(await asked('/api/word')).body.includes('two'); i++) {
        if (i > 100) throw new Error('The new code never answered')
        await Bun.sleep(20)
      }
      await duo.says(ready, 2)
      expect(await asked('/api/word')).toMatchObject({
        by: runtime,
        body: expect.stringContaining('two'),
      })
    },
    time,
  )

  test(
    'several saves in a row end with the last one',
    async () => {
      const before = duo.said().split(ready).length - 1
      for (const word of ['three', 'four', 'five']) {
        writeFileSync(join(root, 'src/routes/api/word/+server.ts'), endpoint(word))
        await Bun.sleep(150)
      }
      await duo.says(ready, before + 1)
      for (let i = 0; (await asked('/api/word')).by !== runtime; i++) {
        if (i > 20 * MOST) throw new Error('The program never answered')
        await Bun.sleep(50)
      }
      expect((await asked('/api/word')).body).toContain('five')
    },
    time,
  )

  test(
    'a new sheet of styles is on the next page',
    async () => {
      const before = duo.said().split(ready).length - 1
      writeFileSync(join(root, 'src/app.css'), '.big { color: blue }\n')
      await Promise.all([duo.says('CSS updated'), bun.says('CSS updated')])
      await duo.says(ready, before + 1)
      const { by, ...page } = await asked('/')
      expect(by).toBe(runtime)
      const { by: _, ...expected } = await asked('/', {}, bun)
      expect(page).toEqual(expected)
    },
    time,
  )

  test(
    'a mistake is said, and the next good save answers again',
    async () => {
      const before = duo.said().split(ready).length - 1
      writeFileSync(join(root, 'src/routes/api/word/+server.ts'), 'export const GET = (')
      await duo.says('✗')
      expect((await asked('/api/word')).status).toBe(500)
      writeFileSync(join(root, 'src/routes/api/word/+server.ts'), endpoint('six'))
      await duo.says(ready, before + 1)
      expect(await asked('/api/word')).toMatchObject({ by: runtime, status: 200 })
    },
    time,
  )

  test(
    'the JavaScript goes on when the compiled server ends, until the next save',
    async () => {
      const before = duo.said().split(ready).length - 1
      expect((await asked('/api/word')).by).toBe(runtime)
      for (const pid of below(duo.child.pid)) if (isThere(pid)) process.kill(pid, 'SIGKILL')
      expect(await asked('/api/word')).toMatchObject({ by: undefined, status: 200 })
      await duo.says('does not answer any more')
      writeFileSync(join(root, 'src/routes/api/word/+server.ts'), endpoint('seven'))
      await duo.says(ready, before + 1)
      expect(await asked('/api/word')).toMatchObject({ by: runtime, status: 200 })
    },
    time,
  )

  test('nothing of it runs on when it ends', async () => {
    const all = below(duo.child.pid)
    expect(all.length).toBeGreaterThan(0)
    duo.child.kill()
    await duo.child.exited
    expect(all.filter(isThere)).toEqual([])
  })
}
