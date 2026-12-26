/** `fyrqo start` on real processes: where the servers it runs listen, and what a signal does to them. */
import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { chmodSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildServices } from '../../src/cli/build-command.ts'
import { start } from '../../src/cli/serve.ts'
import {
  type CommandOptions,
  endProcesses,
  freePort,
  freePorts,
  runCommand,
  until,
} from '../serve/processes.ts'
import { linkFyrqo, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(() => {
  endProcesses()
  remove()
})

const cli = join(import.meta.dir, '..', '..', 'bin', 'fyrqo.ts')
const startApps = (root: string, args: string[] = [], options: CommandOptions = {}) =>
  runCommand([process.execPath, cli, 'start', ...args, '--root', root], options)

/** Builds every service of `root`, quietly; what the build warned about. */
async function buildAll(root: string): Promise<string[]> {
  const log = spyOn(console, 'log').mockImplementation(() => {})
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    await buildServices(root, {}, [], { sbom: false, version: '0.0.0' })
    return warn.mock.calls.map((args) => args.join(' '))
  } finally {
    log.mockRestore()
    warn.mockRestore()
  }
}

/** An answer's text, or `''` while nothing listens. */
const text = (url: string): Promise<string> =>
  fetch(url, { headers: { connection: 'close' } }).then(
    (r) => r.text(),
    () => '',
  )

/** The answers of `count` requests to `url`, each on a connection of its own. */
const asked = (url: string, count = 20): Promise<string[]> =>
  Promise.all(Array.from({ length: count }, () => text(url)))

/** An endpoint that answers with `body`. */
const SAYS = (body: string): string =>
  `const body = ${JSON.stringify(body)}\nexport const GET = () => new Response(body)\n`

/** An app with a folder of its own, which answers its name at `/hello`. */
const app = (name: string): Record<string, string> => ({
  [`${name}/server.ts`]: 'export default {}\n',
  [`${name}/routes/hello/+server.ts`]: SAYS(name),
})

describe('several apps, each on an address of its own', () => {
  test('the first example of the guide: no app answers for another', async () => {
    const guide = readFileSync(join(import.meta.dir, '../../../../docs/guide/services.md'), 'utf8')
    const example = /```ts title="fyrqo\.config\.ts"\n([\s\S]*?)```/.exec(guide)?.[1] ?? ''
    expect(example).toContain("admin: {\n      routes: { include: ['/admin']")
    const root = create({
      'fyrqo.config.ts': example,
      'src/routes/hello/+server.ts': SAYS('the site'),
      'src/routes/admin/+server.ts': SAYS('the admin pages'),
      'src/routes/api/users/+server.ts': SAYS('the users'),
    })
    await buildAll(linkFyrqo(root))
    const first = freePorts(3)
    const command = startApps(root, ['--workers', '2'], { env: { PORT: String(first) } })
    const [web, admin, api] = [0, 1, 2].map((i) => `http://127.0.0.1:${first + i}`)
    const own = [`${web}/hello`, `${admin}/admin`, `${api}/api/users`]
    expect(await until(async () => (await Promise.all(own.map(text))).every(Boolean))).toBe(true)
    for (const [i, says] of ['the site', 'the admin pages', 'the users'].entries())
      expect(new Set(await asked(own[i] ?? ''))).toEqual(new Set([says]))
    // What an app's route lists leave out stays out of its port.
    for (const url of [`${web}/admin`, `${web}/api/users`, `${admin}/hello`, `${api}/admin`])
      expect((await asked(url)).filter((body) => /the (site|admin|users)/.test(body))).toEqual([])
    for (const [i, name] of ['web', 'admin', 'api'].entries())
      expect(command.log()).toContain(`fyrqo start ${name} at http://localhost:${first + i}/`)
    command.signalAll('SIGTERM')
    expect(await command.exited).toBe(0)
  }, 60_000)

  test('an app with an address of its own keeps it, whatever PORT says', async () => {
    const [first, own, listen] = [freePort(), freePort(), freePort()]
    const root = create({
      'fyrqo.config.ts': `export default { server: { host: '127.0.0.1' }, services: {
  billing: { entry: 'billing/server.ts', port: ${own} },
  search: { entry: 'search/server.ts', server: { listen: ['127.0.0.1:${listen}'] } },
  web: { entry: 'web/server.ts' },
} }
`,
      ...app('web'),
      ...app('search'),
      ...app('billing'),
      '.env': `PORT=${first}\n`,
    })
    expect(await buildAll(root)).toEqual([])
    const command = startApps(root, ['--workers', '1'], { cwd: root })
    const urls = [first, own, listen].map((port) => `http://127.0.0.1:${port}/hello`)
    const answers = () => Promise.all(urls.map(text))
    expect(await until(async () => (await answers()).every(Boolean))).toBe(true)
    expect(await answers()).toEqual(['web', 'billing', 'search'])
    command.signalAll('SIGTERM')
    expect(await command.exited).toBe(0)
  }, 30_000)

  test('two apps with one address: nothing starts, and both are named', async () => {
    const port = freePort()
    const root = create({
      'fyrqo.config.ts': `export default { services: {
  web: { entry: 'web/server.ts', port: ${port} },
  search: { entry: 'search/server.ts' },
  billing: { entry: 'billing/server.ts', port: ${port}, host: '127.0.0.1' },
} }
`,
      ...app('web'),
      ...app('search'),
      ...app('billing'),
    })
    const problem = `web and billing can't run on one machine: they have the same address (0.0.0.0:${port} and 127.0.0.1:${port})`
    expect((await buildAll(root)).join('\n')).toContain(problem)
    const command = startApps(root, ['--workers', '2'])
    expect(await Promise.race([command.exited, Bun.sleep(10_000)])).toBe(1)
    expect(command.log()).toContain(problem)
    expect(command.log()).not.toContain('fyrqo start ')
  }, 30_000)

  test('start() in one process: a second app needs another address until the first has stopped', async () => {
    const root = create({
      'fyrqo.config.ts': `export default { services: {
  web: { entry: 'web/server.ts' },
  billing: { entry: 'billing/server.ts' },
} }
`,
      ...app('web'),
      ...app('billing'),
    })
    await buildAll(root)
    const dist = join(root, 'dist')
    const at = (port: number) => ({
      dist,
      argv: ['--port', String(port), '--host', '127.0.0.1', '--workers', '1'],
    })
    const [port, other] = [freePort(), freePort()]
    const web = await start('web', at(port))
    await expect(start('billing', at(port))).rejects.toThrow(
      `web and billing can't run on one machine: they have the same address (127.0.0.1:${port}), so start billing with \`argv: ['--port', …]\``,
    )
    const billing = await start('billing', at(other))
    expect([await text(`${web.url}hello`), await text(`${billing.url}hello`)]).toEqual([
      'web',
      'billing',
    ])
    await Promise.all([web.stop(), billing.stop()])
    const again = await start('billing', at(port))
    expect(await text(`${again.url}hello`)).toBe('billing')
    await again.stop()
  }, 30_000)

  test('a build for a runtime this version does not know: nothing starts', async () => {
    const root = create({
      'fyrqo.config.ts': "export default { services: { web: { entry: 'web/server.ts' } } }\n",
      ...app('web'),
      'dist/web/service.json': '{ "runtime": "cobol" }',
      'dist/web/server/entry.js': 'throw new Error("started")\n',
    })
    const says =
      '[fyrqo] The service "web" was built for the runtime "cobol", which this version of Fyrqo does not know (it runs ts, rust, duoryn). Build it again with `fyrqo build web`, or start it with the version of Fyrqo that built it.'
    await expect(start('web', { dist: join(root, 'dist') })).rejects.toThrow(says)
    const command = startApps(root, ['web'])
    expect(await command.exited).toBe(1)
    await until(() => command.log().includes(says))
    expect(command.log()).not.toContain('started')
  }, 30_000)
})

describe("what follows `--` is the app's own", () => {
  test('one app, and several', async () => {
    const own = "process.argv.slice(process.argv.indexOf('--') + 1).join(' ')"
    const endpoint = `export const GET = () => new Response(${own})\n`
    const root = create({
      'fyrqo.config.ts': `export default { server: { host: '127.0.0.1' }, services: {
  web: { entry: 'web/server.ts' },
  api: { entry: 'api/server.ts' },
} }
`,
      'web/server.ts': 'export default {}\n',
      'web/routes/hello/+server.ts': endpoint,
      'api/server.ts': 'export default {}\n',
      'api/routes/hello/+server.ts': endpoint,
    })
    await buildAll(root)
    for (const names of [['web'], []]) {
      const count = names.length || 2
      const first = freePorts(count)
      const options = ['--root', root, '--port', String(first), '--workers', '1']
      const command = runCommand([
        ...[process.execPath, cli, 'start', ...names, ...options],
        ...['--', '--name', 'value', 'web'],
      ])
      const urls = Array.from({ length: count }, (_, i) => `http://127.0.0.1:${first + i}/hello`)
      const answers = () => Promise.all(urls.map(text))
      expect(await until(async () => (await answers()).every(Boolean))).toBe(true)
      expect(await answers()).toEqual(urls.map(() => '--name value web'))
      command.signalAll('SIGTERM')
      expect(await command.exited).toBe(0)
    }
    const late = startApps(root, ['--', '--exclude', '/hello'])
    expect(await late.exited).toBe(1)
    expect(late.log()).toContain('--exclude stands after `--`')
  }, 60_000)

  test.if(process.platform !== 'win32')(
    'a Rust server gets it after its options',
    async () => {
      const root = create({
        'fyrqo.config.ts':
          "export default { backend: { runtime: 'rust' }, resources: { workers: 1 } }\n",
        'dist/server/app': `#!${process.execPath}\nconsole.log('got ' + process.argv.slice(2).join(' '))\n`,
        'dist/server/serve.json': '{}',
      })
      chmodSync(join(root, 'dist', 'server', 'app'), 0o755)
      const command = runCommand([
        ...[process.execPath, cli, 'start', '--root', root, '--port', '3000'],
        ...['--', '--name', 'value'],
      ])
      expect(await command.exited).toBe(0)
      expect(command.log()).toContain('got --port 3000 --workers=1 -- --name value')
    },
    20_000,
  )
})

/** What stands in for a Rust server's binary: it says each signal, and ends by itself 700 ms after the first. */
const BINARY = (code: number): string => `#!${process.execPath}
let stopping = false
for (const signal of ['SIGTERM', 'SIGINT'])
  process.on(signal, () => {
    console.log('binary got ' + signal)
    if (stopping) return
    stopping = true
    setTimeout(() => {
      console.log('binary finished')
      process.exit(${code})
    }, 700)
  })
setInterval(() => {}, 1000)
console.log('binary runs')
`

describe.if(process.platform !== 'win32')('fyrqo start and a signal that comes again', () => {
  test('several apps: what is in flight in each finishes, and the command ends after them', async () => {
    const [web, api] = [freePort(), freePort()]
    const slow =
      'export async function GET() { await new Promise((r) => setTimeout(r, 1200)); return new Response("finished") }\n'
    const root = create({
      'fyrqo.config.ts': `export default { services: {
  web: { entry: 'web/server.ts', port: ${web}, host: '127.0.0.1' },
  api: { entry: 'api/server.ts', port: ${api}, host: '127.0.0.1' },
} }
`,
      'web/server.ts': 'export default {}\n',
      'web/routes/slow/+server.ts': slow,
      'api/server.ts': 'export default {}\n',
      'api/routes/slow/+server.ts': slow,
    })
    await buildAll(root)
    const command = startApps(root, ['--workers', '2'])
    const urls = [web, api].map((port) => `http://127.0.0.1:${port}/slow`)
    expect(await until(async () => (await Promise.all(urls.map(text))).every(Boolean))).toBe(true)
    const pending = [...urls, ...urls, ...urls].map(text)
    await Bun.sleep(300)
    for (const signal of ['SIGTERM', 'SIGTERM', 'SIGINT', 'SIGTERM'] as const) {
      command.signalAll(signal)
      await Bun.sleep(100)
    }
    expect(await Promise.all(pending)).toEqual(pending.map(() => 'finished'))
    expect(await command.exited).toBe(0)
  }, 30_000)

  test.each([
    ['ends with its server', 0],
    ['says that its server failed', 3],
  ])(
    'a Rust server: the command waits for it, and %s',
    async (_, code) => {
      const root = create({
        'fyrqo.config.ts': "export default { backend: { runtime: 'rust' } }\n",
        'dist/server/app': BINARY(code),
        'dist/server/serve.json': '{}',
      })
      chmodSync(join(root, 'dist', 'server', 'app'), 0o755)
      const command = startApps(root)
      expect(await until(() => command.log().includes('binary runs'))).toBe(true)
      process.kill(command.pid, 'SIGTERM')
      await Bun.sleep(200)
      process.kill(command.pid, 'SIGTERM')
      expect(await command.exited).toBe(code)
      expect(command.log().match(/binary (got \w+|finished)/g)).toEqual([
        'binary got SIGTERM',
        'binary got SIGTERM',
        'binary finished',
      ])
    },
    20_000,
  )
})
