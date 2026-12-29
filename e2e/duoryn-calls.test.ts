/**
 * End-to-end: endpoints and pages of a server in Duoryn that call another server (`fixtures/duoryn-calls.ts`). Each
 * request is asked of the same app on Bun alone too, and the answers are the same, with the usual options and with
 * narrow ones. Skipped without the compiler (`FYRQO_DUORYN`) and where Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type ChildProcess, spawn } from 'node:child_process'
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { thisSystem } from '../packages/fyrqo/src/cli/languages/systems.ts'
import { linkFyrqo, projects, TSCONFIG } from '../packages/fyrqo/test/cli/fixtures/app.ts'
import { freePort } from '../scripts/local-server.ts'
import {
  CALL_CASES,
  CALL_FILES,
  CALLS_THAT_STAY,
  NARROW,
  NARROW_CASES,
  OTHER,
  otherServer,
} from './fixtures/duoryn-calls.ts'

const runs = Boolean(process.env.FYRQO_DUORYN) && thisSystem()?.startsWith('linux-x64') === true
const cli = resolve(import.meta.dir, '../packages/fyrqo/bin/fyrqo.ts')
const RUNTIMES = ['ts', 'duoryn'] as const
const { create, remove } = projects()

const configured = (server: string): string =>
  `import { defineConfig } from 'fyrqo/config'\nexport default defineConfig({ server: { ${server} } })\n`

describe.skipIf(!runs)('calls to other servers from a server in Duoryn', () => {
  const work = mkdtempSync(join(tmpdir(), 'duoryn-calls-'))
  const children: ChildProcess[] = []
  let other: Awaited<ReturnType<typeof otherServer>>
  let root = ''
  let built = ''

  /** Builds the app with these options for both runtimes and starts them: the addresses, Bun's first. */
  async function served(name: string, server: string): Promise<{ urls: string[]; duo: number }> {
    writeFileSync(join(root, 'fyrqo.config.ts'), configured(server))
    const urls: string[] = []
    let duo = 0
    for (const runtime of RUNTIMES) {
      const run = Bun.spawnSync([process.execPath, cli, 'build', '--runtime', runtime], {
        cwd: root,
      })
      if (!run.success) throw new Error(`${run.stdout}${run.stderr}`)
      built = String(run.stdout)
      const build = join(work, name, runtime)
      cpSync(join(root, 'dist'), build, { recursive: true })
      const port = freePort()
      const child = spawn(process.execPath, [join(build, 'index.js')], {
        cwd: work,
        stdio: 'ignore',
        env: {
          ...process.env,
          NODE_ENV: 'production',
          PORT: String(port),
          HOST: '127.0.0.1',
          FYRQO_WORKERS: '1',
          [OTHER]: other.url,
        },
      })
      children.push(child)
      duo = child.pid ?? 0
      const url = `http://127.0.0.1:${port}`
      for (
        let i = 0;
        !(await fetch(url).then(
          (r) => r.ok,
          () => false,
        ));
        i++
      ) {
        if (i > 200 || child.exitCode !== null) throw new Error(`${runtime} does not answer`)
        await Bun.sleep(50)
      }
      urls.push(url)
    }
    return { urls, duo }
  }

  /** What a visitor gets, and how often the other server was sent something for it. */
  async function ask(url: string, path: string, init: RequestInit = {}) {
    const before = other.sent()
    const answer = await fetch(url + path, init)
    const headers = [...answer.headers].filter(
      ([name]) => !['date', 'connection', 'keep-alive'].includes(name),
    )
    const body = (await answer.text()).replaceAll(url, '')
    return { status: answer.status, headers, body, sent: other.sent() - before }
  }

  let usual: Awaited<ReturnType<typeof served>>
  let narrow: Awaited<ReturnType<typeof served>>
  beforeAll(async () => {
    other = await otherServer()
    root = create({
      'package.json': '{"name":"shop","private":true,"type":"module"}',
      'tsconfig.json': JSON.stringify({
        ...JSON.parse(TSCONFIG),
        include: ['src', '.fyrqo/types'],
      }),
      'src/routes/+page.tsx': 'export default () => <h1>Shop</h1>\n',
      ...CALL_FILES,
    })
    linkFyrqo(root, { typescript: true })
    narrow = await served('narrow', NARROW)
    usual = await served('usual', '')
  }, 600_000)

  afterAll(async () => {
    const ends = children.map((child) => new Promise((done) => child.once('exit', done)))
    for (const child of children) child.kill('SIGTERM')
    await Promise.all(ends)
    other?.stop()
    remove()
    rmSync(work, { recursive: true, force: true })
  })

  test('the build compiles them, and says why one stays JavaScript', () => {
    const answers = /Duoryn answers (.*), and sends/.exec(built)?.[1]
    const routes = Object.keys(CALL_FILES)
      .map((file) => /src\/routes(\/out\/\w+)\//.exec(file)?.[1])
      .filter((route) => route !== undefined)
    for (const route of routes)
      if (!(route in CALLS_THAT_STAY)) expect(answers).toMatch(new RegExp(` ${route}(,|$)`))
    for (const [route, why] of Object.entries(CALLS_THAT_STAY)) {
      expect(answers).not.toContain(` ${route}`)
      expect(built.split('\n').find((line) => line.startsWith(`  ${route}: `))).toContain(why)
    }
  })

  for (const [name, cases, of] of [
    ['', CALL_CASES, () => usual],
    ['with narrow options: ', NARROW_CASES, () => narrow],
  ] as const)
    for (const [path, init] of cases)
      test(`${name}${init?.method ?? 'GET'} ${decodeURIComponent(path)}`, async () => {
        const [alone = '', duo = ''] = of().urls
        expect(await ask(duo, path, init)).toEqual(await ask(alone, path, init))
      })

  test('the program makes the calls itself, and one that waits holds up nobody', async () => {
    const [, url = ''] = usual.urls
    const below = (pid: number): number[] =>
      readdirSync(`/proc/${pid}/task`)
        .flatMap((task) =>
          readFileSync(`/proc/${pid}/task/${task}/children`, 'utf8').trim().split(' '),
        )
        .filter(Boolean)
        .flatMap((child) => [Number(child), ...below(Number(child))])
    const isJavaScript = (pid: number): boolean =>
      !readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes('/server/app')
    const javascript = [usual.duo, ...below(usual.duo)].filter(isJavaScript)
    for (const pid of javascript) process.kill(pid, 'SIGSTOP')
    try {
      for (const path of ['/user', '/user/more', '/numbers', '/gzip', '/raw', '/away', '/mark']) {
        const signal = AbortSignal.timeout(2000)
        const answer = await fetch(`${url}/out/json?path=${path}`, { signal })
        expect([path, answer.status]).toEqual([path, 200])
      }
      // Two of its calls wait 400 ms, both at the same time.
      const started = performance.now()
      expect((await fetch(`${url}/out/both?path=/slow`)).status).toBe(200)
      expect(performance.now() - started).toBeLessThan(750)
      const page = await fetch(`${url}/out/page`, { headers: { accept: 'text/html' } })
      expect(await page.text()).toMatch(/<h1>Zoë [^<]*b/)
      // Far more than there are processors, or workers: each waits 400 ms for the other server.
      const begun = performance.now()
      const waiting = Array.from({ length: 300 }, async () => {
        const answer = await fetch(`${url}/out/text?path=/slow`)
        expect(answer.status).toBe(200)
        await answer.text()
      })
      await Bun.sleep(100)
      const quick = performance.now()
      expect((await fetch(url)).status).toBe(200)
      expect(performance.now() - quick).toBeLessThan(1000)
      await Promise.all(waiting)
      // One after the other they would take two minutes.
      expect(performance.now() - begun).toBeLessThan(10_000)
    } finally {
      for (const pid of javascript) process.kill(pid, 'SIGCONT')
    }
  }, 30_000)
})
