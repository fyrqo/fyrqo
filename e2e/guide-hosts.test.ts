/**
 * End-to-end: the commands the deployment page prints. For each host that can run here a starter is made, built and
 * started with the command of its row, and once with the page's own server. The page, its scripts, its style, its icon
 * and an endpoint answer 200, each with its type.
 */
import { afterAll, expect, test } from 'bun:test'
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { cargoBin } from '../packages/fyrqo/src/cli/rust.ts'
import { INLINE_CSS_LIMIT } from '../packages/fyrqo/src/config/defaults.ts'
import { startLocal } from '../scripts/local-server.ts'

const repo = join(import.meta.dir, '..')
const work = realpathSync(mkdtempSync(join(tmpdir(), 'fyrqo-hosts-e2e-')))
afterAll(() => rmSync(work, { recursive: true, force: true }))

const page = readFileSync(join(repo, 'docs', 'guide', 'deployment.md'), 'utf8')

/** The rows of the table of adapters whose command starts what the build wrote. */
const hosts = page.split('\n').flatMap((line) => {
  const cells = line.split('|').map((cell) => /`([^`]+)`/.exec(cell)?.[1] ?? cell.trim())
  const [, name = '', from = '', , command = ''] = cells
  const adapter = /^fyrqo\/adapters\/(.+)/.exec(from)?.[1]
  if (!adapter || !command.includes('dist/')) return []
  return [{ name: name.split(' ')[0], adapter, command }]
})

function run(cwd: string, ...cmd: string[]): void {
  const done = Bun.spawnSync(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' })
  expect(done.exitCode, `${done.stdout.toString()}${done.stderr.toString()}`).toBe(0)
}

/** A starter with pages and an endpoint, built by its own command. */
function starter(name: string, ...flags: string[]): string {
  const create = join(repo, 'packages/create-fyrqo/src/index.ts')
  const fixed = ['--yes', '--no-install', '--no-git', '--kind', 'app-api']
  run(work, process.execPath, create, name, ...fixed, ...flags)
  const app = join(work, name)
  mkdirSync(join(app, 'node_modules'))
  symlinkSync(join(repo, 'packages/fyrqo'), join(app, 'node_modules/fyrqo'), 'dir')
  // A short style is part of the page. This one is long enough for a file.
  const long = 'x'.repeat(INLINE_CSS_LIMIT)
  appendFileSync(join(app, 'src/app.css'), `.long { background: url("data:,${long}") }\n`)
  run(app, process.execPath, 'node_modules/fyrqo/bin/fyrqo.ts', 'build')
  return app
}

/** Starts `command` in `app` as a shell does, and asks the server for everything a visitor of its page gets. */
async function expectAnswers(app: string, command: string): Promise<void> {
  const words = command.split(' ')
  const set = words.filter((word) => /^[A-Z_]+=/.test(word))
  const server = await startLocal(
    command,
    (port) =>
      // The port a command prints is an example: the test takes a free one.
      Bun.spawn(
        words.slice(set.length).map((word) => (word === '8080' ? String(port) : word)),
        {
          cwd: app,
          env: {
            ...process.env,
            NODE_ENV: undefined,
            PORT: String(port),
            FYRQO_WORKERS: '2',
            ...Object.fromEntries(set.map((word) => word.split('='))),
          },
          stdout: 'ignore',
          stderr: 'inherit',
        },
      ),
    '/',
  )
  try {
    const get = async (path: string) => {
      const response = await fetch(new URL(path, server.origin))
      const type = response.headers.get('content-type')?.split(';')[0]
      return { answer: `${response.status} ${type}`, text: await response.text() }
    }
    const { answer, text } = await get('/')
    expect(answer).toBe('200 text/html')
    expect(text).toContain('<h1>Welcome to Fyrqo</h1>')
    const files = new Set(text.match(/\/(?:_fyrqo\/[^"]+\.(?:js|css)|favicon\.svg)/g))
    const answers = [...files].map(async (f) => `${extname(f)} ${(await get(f)).answer}`)
    expect([...new Set(await Promise.all(answers))].sort()).toEqual([
      '.css 200 text/css',
      '.js 200 text/javascript',
      '.svg 200 image/svg+xml',
    ])
    expect((await get('/api/hello')).answer).toBe('200 application/json')
  } finally {
    server.proc.kill()
    await server.proc.exited
  }
}

test('the table has the hosts that can run here', () => {
  expect(hosts.map(({ adapter }) => adapter)).toEqual(['bun', 'node', 'deno', 'rust'])
})

for (const { name, adapter, command } of hosts) {
  const tool = adapter === 'rust' ? cargoBin() : adapter
  test.skipIf(!Bun.which(tool))(
    `${name}: ${command}`,
    async () => {
      const backend = adapter === 'rust' ? ['--backend', 'rust'] : []
      await expectAnswers(starter(adapter, '--adapter', adapter, ...backend), command)
    },
    600_000,
  )
}

test('your own host: server.ts', async () => {
  const [, server = ''] = /```ts title="server\.ts"\n([\s\S]*?)```/.exec(page) ?? []
  const app = starter('own')
  writeFileSync(join(app, 'server.ts'), server)
  await expectAnswers(app, 'bun server.ts')
}, 60_000)
