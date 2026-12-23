/** Named apps with one jobs folder: who runs its schedules. */
import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { JobsHost } from '#jobs'
import { buildServices } from '../../src/cli/build-command.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { scheduleNotes, sharedSchedules } from '../../src/cli/job-apps.ts'
import { endProcesses, freePorts, runCommand, until } from '../serve/processes.ts'
import { linkFyrqo, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(() => {
  endProcesses()
  remove()
})

const cli = join(import.meta.dir, '..', '..', 'bin', 'fyrqo.ts')

describe('the schedules of a folder that several apps have', () => {
  const app = (services: string, more = '') =>
    linkFyrqo(
      create({
        'fyrqo.config.ts': `import { staticAdapter } from 'fyrqo/adapters/static'
import { cloudflareAdapter } from 'fyrqo/adapters/cloudflare'
export const hosts = { staticAdapter, cloudflareAdapter }
export default { ${more} services: { ${services} } }
`,
        'src/jobs/nightly.ts': `import { job } from 'fyrqo/jobs'
export default job({ schedule: '@daily', run() {} })
`,
        'src/server.ts': `export default { server: { jobs: 'only' } }\n`,
        'own/server.ts': 'export default {}\n',
      }),
    )
  const database = `data: { db: { driver: 'sqlite', path: 'app.db' } }, jobs: { driver: 'database' },`

  for (const [what, services, more, run, left] of [
    ['the first in the config', 'web: {}, admin: {}, api: {}', '', ['web'], ['admin', 'api']],
    [
      'not one that runs no jobs',
      `web: { server: { jobs: 'off' } }, api: {}`,
      '',
      ['api'],
      ['web'],
    ],
    [
      'the one that asks for them',
      `web: {}, api: { server: { jobs: 'on' } }`,
      '',
      ['api'],
      ['web'],
    ],
    [
      'its start file can ask too',
      `web: {}, worker: { entry: 'src/server.ts' }`,
      '',
      ['worker'],
      ['web'],
    ],
    [
      'a static host has no server',
      'site: { adapter: staticAdapter() }, api: {}',
      '',
      ['api'],
      ['site'],
    ],
    [
      'Pages has no crons',
      `site: { adapter: cloudflareAdapter({ target: 'pages' }) }, api: {}`,
      '',
      ['api'],
      ['site'],
    ],
    ['one queue gives each tick to one', 'web: {}, api: {}', database, undefined, undefined],
    [
      'two queues do not',
      `web: {}, api: { data: { db: { driver: 'sqlite', path: 'api.db' } } }`,
      database,
      ['web'],
      ['api'],
    ],
    ['all of them ask', `web: {}, api: {}`, `server: { jobs: 'on' },`, ['web'], ['api']],
    ['nobody runs jobs', 'web: {}, api: {}', `server: { jobs: 'off' },`, undefined, undefined],
    ['a folder of its own', `web: {}, own: { entry: 'own/server.ts' }`, '', undefined, undefined],
  ] as const)
    test(`${what}: ${services}`, async () => {
      const root = app(services, more)
      const names = Object.keys((await loadConfig(root)).services)
      const apps = await Promise.all(names.map((name) => loadConfig(root, 'production', {}, name)))
      const wanted = run && { folder: 'src/jobs', run: [...run], left: [...left] }
      expect(await Promise.all(apps.map(sharedSchedules))).toEqual(
        apps.map((config) => (config.jobsDir.endsWith('src/jobs') ? wanted : undefined)),
      )
      expect((await scheduleNotes(apps)).size).toBe(wanted ? 1 : 0)
    })

  test('a tick runs its job once, in the app that the build and the start name', async () => {
    const root = linkFyrqo(
      create({
        'fyrqo.config.ts': 'export default { services: { web: {}, api: {}, admin: {} } }\n',
        'src/routes/+server.ts': 'export const GET = () => new Response("ok")\n',
        'src/jobs/nightly.ts': `import { appendFileSync } from 'node:fs'
import { job } from 'fyrqo/jobs'
export default job({ schedule: '* * * * *', run: () => appendFileSync(process.env.TEST_JOBS ?? '', 'ran\\n') })
`,
      }),
    )
    const note = 'jobs: the schedules of src/jobs run in web, not in api and admin'
    const log = spyOn(console, 'log').mockImplementation(() => {})
    await buildServices(root, {}, [], { sbom: false, version: '0.0.0' })
    const said = log.mock.calls.map(String)
    log.mockRestore()
    expect(said.filter((line) => line.includes(note))).toHaveLength(3)
    const runs = join(root, 'runs.txt')
    process.env.TEST_JOBS = runs
    for (const name of ['web', 'api', 'admin']) {
      const { handler }: { handler: { jobs: JobsHost } } = await import(
        join(root, 'dist', name, 'server', 'entry.js')
      )
      const quiet = spyOn(console, 'log').mockImplementation(() => {})
      await handler.jobs.scheduled(Date.now(), {})
      // What is sent runs in each of them.
      if (name === 'api') await handler.jobs.client({}).send('nightly')
      await Bun.sleep(20)
      quiet.mockRestore()
      expect([name, readFileSync(runs, 'utf8')]).toEqual([
        name,
        name === 'web' ? 'ran\n' : 'ran\nran\n',
      ])
      // The Rust server reads its schedules here.
      const manifest = JSON.parse(
        readFileSync(join(root, 'dist', name, 'server', 'jobs.json'), 'utf8'),
      )
      expect(manifest.jobs.nightly.schedule).toBe(name === 'web' ? '* * * * *' : undefined)
    }
    delete process.env.TEST_JOBS
    const start = (...args: string[]) =>
      runCommand([process.execPath, cli, 'start', ...args, '--root', root, '--workers', '1'], {
        env: { PORT: String(freePorts(3)) },
      })
    const listens = (command: ReturnType<typeof start>, count: number) =>
      until(() => command.log().split(/fyrqo start \w+ at /).length > count)
    const all = start()
    expect(await listens(all, 3)).toBe(true)
    expect(all.log().split(note)).toHaveLength(2)
    const one = start('api')
    expect(await listens(one, 1)).toBe(true)
    expect(one.log()).toContain('This start has none of them.')
    for (const command of [all, one]) command.signalAll('SIGTERM')
    expect(await Promise.all([all.exited, one.exited])).toEqual([0, 0])
  }, 30_000)
})
