/** Named apps with one jobs folder, or one queue: who runs what. */
import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { JobsHost } from '#jobs'
import { buildServices } from '../../src/cli/build-command.ts'
import { loadConfig, type ResolvedConfig } from '../../src/cli/config.ts'
import { queueNames, scheduleNotes, sharedSchedules } from '../../src/cli/job-apps.ts'
import { endProcesses, freePorts, runCommand, until } from '../serve/processes.ts'
import { linkFyrqo, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(() => {
  endProcesses()
  remove()
})

const cli = join(import.meta.dir, '..', '..', 'bin', 'fyrqo.ts')

const nightly = `import { job } from 'fyrqo/jobs'
export default job({ schedule: '@daily', run() {} })
`
const database = `data: { db: { driver: 'sqlite', path: 'app.db' } }, jobs: { driver: 'database' },`

/** The apps of a project with a source folder for all, and one more folder. */
async function appsOf(services: string, more = ''): Promise<ResolvedConfig[]> {
  const root = linkFyrqo(
    create({
      'fyrqo.config.ts': `import { staticAdapter } from 'fyrqo/adapters/static'
import { cloudflareAdapter } from 'fyrqo/adapters/cloudflare'
export const hosts = { staticAdapter, cloudflareAdapter }
export default { ${more} services: { ${services} } }
`,
      'src/jobs/nightly.ts': nightly,
      'src/server.ts': `export default { server: { jobs: 'only' } }\n`,
      'own/jobs/nightly.ts': nightly,
      'own/server.ts': 'export default {}\n',
    }),
  )
  const names = Object.keys((await loadConfig(root)).services)
  return Promise.all(names.map((name) => loadConfig(root, 'production', {}, name)))
}

/** The jobs of a built app. */
async function jobsOf(root: string, app: string): Promise<JobsHost> {
  const entry = join(root, 'dist', app, 'server', 'entry.js')
  const { handler }: { handler: { jobs: JobsHost } } = await import(entry)
  return handler.jobs
}

describe('the schedules of a folder that several apps have', () => {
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
      const apps = await appsOf(services, more)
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
      const jobs = await jobsOf(root, name)
      const quiet = spyOn(console, 'log').mockImplementation(() => {})
      await jobs.scheduled(Date.now(), {})
      // What is sent runs in each of them.
      if (name === 'api') await jobs.client({}).send('nightly')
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

describe('jobs of the same name in one queue', () => {
  for (const [what, services, more, wanted, others] of [
    [
      'the name has the app in front; apps with one file for it have one name',
      `web: {}, admin: {}, own: { entry: 'own/server.ts' }`,
      database,
      ['web/nightly', 'web/nightly', 'own/nightly'],
      ['own/nightly', 'own/nightly', 'web/nightly'],
    ],
    ['one file is one job', 'web: {}, admin: {}', database, [undefined, undefined], ['', '']],
    [
      'one database, its path written in two ways',
      `web: {}, own: { entry: 'own/server.ts', data: { db: { driver: 'sqlite', path: './app.db' } } }`,
      database,
      ['web/nightly', 'own/nightly'],
      ['own/nightly', 'web/nightly'],
    ],
    [
      'two databases',
      `web: {}, own: { entry: 'own/server.ts', data: { db: { driver: 'sqlite', path: 'own.db' } } }`,
      database,
      [undefined, undefined],
      ['', ''],
    ],
    ['in memory', `web: {}, own: { entry: 'own/server.ts' }`, '', [undefined, undefined], ['', '']],
  ] as const)
    test(what, async () => {
      const queues = await Promise.all((await appsOf(services, more)).map(queueNames))
      expect(queues.map(({ names }) => names.nightly)).toEqual([...wanted])
      expect(queues.map((queue) => queue.others.join())).toEqual([...others])
    })

  test('each app runs its own schedule, and what it sent', async () => {
    const mail = (app: string) => `import { appendFileSync } from 'node:fs'
import { job } from 'fyrqo/jobs'
export default job({ schedule: '* * * * *', run: (_ctx, by) => appendFileSync(process.env.TEST_JOBS ?? '', \`${app} \${by}\\n\`) })
`
    const root = linkFyrqo(
      create({
        'fyrqo.config.ts': `export default {
  data: { db: { driver: 'sqlite', path: \`\${import.meta.dir}/app.db\` } },
  jobs: { driver: 'database' },
  services: { web: { entry: 'web/server.ts' }, billing: { entry: 'billing/server.ts' } },
}
`,
        ...Object.fromEntries(
          ['web', 'billing'].flatMap((app) => [
            [`${app}/server.ts`, 'export default {}\n'],
            [`${app}/routes/+server.ts`, 'export const GET = () => new Response("ok")\n'],
            [`${app}/jobs/mail.ts`, mail(app)],
          ]),
        ),
        'billing/jobs/invoice.ts': nightly.replace("schedule: '@daily', ", ''),
      }),
    )
    const quiet = spyOn(console, 'log').mockImplementation(() => {})
    await buildServices(root, {}, [], { sbom: false, version: '0.0.0' })
    const runs = join(root, 'runs.txt')
    process.env.TEST_JOBS = runs
    const [web, billing] = await Promise.all([jobsOf(root, 'web'), jobsOf(root, 'billing')])
    const now = Date.now()
    await web.scheduled(now, {})
    await billing.scheduled(now, {})
    billing.queueOnly()
    await billing.client({}).send('mail', 'billing')
    await billing.client({}).send('invoice')
    // Another app's jobs are not among those that this one has never heard of.
    expect(await web.runtime.queue.names?.(Date.now())).toEqual([])
    await web.scheduled(now, {})
    await billing.scheduled(now, {})
    quiet.mockRestore()
    delete process.env.TEST_JOBS
    expect(readFileSync(runs, 'utf8')).toBe('web undefined\nbilling undefined\nbilling billing\n')
    // The Rust server reads the names here.
    const manifest = readFileSync(join(root, 'dist', 'web', 'server', 'jobs.json'), 'utf8')
    expect(JSON.parse(manifest)).toMatchObject({
      names: { mail: 'web/mail' },
      others: ['billing/mail', 'invoice'],
    })
  }, 30_000)
})
