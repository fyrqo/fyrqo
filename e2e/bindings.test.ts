/**
 * End-to-end: `bindings` of the config on the JavaScript servers and in Rust (`fixtures/duoryn-bindings.ts`): each gives
 * the app the same object, and so the same answers as Bun. `duoryn-bindings.test.ts` has the server in Duoryn.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type ChildProcess, spawn } from 'node:child_process'
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { linkFyrqo, projects, TSCONFIG } from '../packages/fyrqo/test/cli/fixtures/app.ts'
import { freePort } from '../scripts/local-server.ts'
import { BOUND_CASES, BOUND_FILES, fillShelf, SHELF } from './fixtures/duoryn-bindings.ts'
import { got, hasRust } from './fixtures/duoryn-both.ts'

const cli = resolve(import.meta.dir, '../packages/fyrqo/bin/fyrqo.ts')

/** How each server is built and started. `there`: whether this machine has it. */
const HOSTS = [
  { name: 'bun', start: [process.execPath, 'index.js'], there: true },
  { name: 'node', start: ['node', 'node/index.js'], there: Bun.which('node') !== null },
  {
    name: 'deno',
    start: ['deno', 'run', '-A', 'deno/server.js'],
    there: Bun.which('deno') !== null,
  },
  { name: 'rust', start: ['server/app'], there: hasRust },
]

const configured = (name: string): string =>
  name === 'rust'
    ? `import { defineConfig } from 'fyrqo/config'
export default defineConfig({ backend: { runtime: 'rust' }, rust: { release: false }, bindings: { DB: './src/db.ts' } })
`
    : `import { defineConfig } from 'fyrqo/config'
import { ${name}Adapter } from 'fyrqo/adapters/${name}'
export default defineConfig({ adapter: ${name}Adapter(), bindings: { DB: './src/db.ts' } })
`

describe('an object of `bindings` is the same on every server', () => {
  const { create, remove } = projects()
  const work = mkdtempSync(join(tmpdir(), 'bindings-'))
  const shelf = mkdtempSync(join(tmpdir(), 'bindings-shelf-'))
  const children: ChildProcess[] = []
  const urls = new Map<string, string>()

  beforeAll(async () => {
    const root = create({
      'package.json': '{"name":"shop","private":true,"type":"module"}',
      'tsconfig.json': JSON.stringify({
        ...JSON.parse(TSCONFIG),
        include: ['src', '.fyrqo/types'],
      }),
      'src/routes/+page.tsx': 'export default () => <h1>Shop</h1>\n',
      ...BOUND_FILES,
    })
    linkFyrqo(root, { typescript: true })
    for (const { name, start, there } of HOSTS) {
      if (!there) continue
      writeFileSync(join(root, 'fyrqo.config.ts'), configured(name))
      const run = Bun.spawnSync([process.execPath, cli, 'build'], { cwd: root })
      if (!run.success) throw new Error(`${name}: ${run.stdout}${run.stderr}`)
      const build = join(work, name)
      cpSync(join(root, 'dist'), build, { recursive: true })
      const port = freePort()
      const [program = '', ...args] = start
      const child = spawn(name === 'rust' ? join(build, program) : program, args, {
        cwd: build,
        stdio: 'ignore',
        env: {
          ...process.env,
          NODE_ENV: 'production',
          PORT: String(port),
          HOST: '127.0.0.1',
          FYRQO_WORKERS: '1',
          [SHELF]: shelf,
        },
      })
      children.push(child)
      const url = `http://127.0.0.1:${port}`
      const isUp = () =>
        fetch(url)
          .then((r) => r.ok)
          .catch(() => false)
      for (let i = 0; !(await isUp()); i++) {
        if (i > 200 || child.exitCode !== null) throw new Error(`${name} does not answer`)
        await Bun.sleep(50)
      }
      urls.set(name, url)
    }
  }, 900_000)
  afterAll(() => {
    for (const child of children) child.kill('SIGTERM')
    remove()
    for (const dir of [work, shelf]) rmSync(dir, { recursive: true, force: true })
  })

  for (const [path, , init] of BOUND_CASES)
    test(`${init?.method ?? 'GET'} ${path}`, async () => {
      const answers = new Map<string, unknown>()
      for (const [name, url] of urls) {
        fillShelf(shelf)
        const { status, body } = await got(url, path, init)
        answers.set(name, { status, body })
      }
      for (const answer of answers.values()) expect(answer).toEqual(answers.get('bun'))
    })
})
