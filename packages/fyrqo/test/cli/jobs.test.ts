import { Database } from 'bun:sqlite'
import { expect, spyOn, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { jobsHost } from '#jobs'
import { loadConfig } from '../../src/cli/config.ts'
import { jobFiles, jobsEntry } from '../../src/cli/jobs-build.ts'
import { formatJobs, jobsCommand } from '../../src/cli/jobs-command.ts'
import { serverlessJobsNotes, serverlessNote } from '../../src/cli/workers.ts'
import { createData } from '../../src/data/index.ts'
import { job } from '../../src/jobs/job.ts'
import { routeTypes, scanRoutes } from '../../src/router/scan.ts'
import { buildApp, linkFyrqo, projects } from './fixtures/app.ts'

const adapter = (name: string) => ({ name: `fyrqo/adapters/${name}`, build: async () => {} })

test('src/jobs: one job per file, named by it; tests, declarations and other files are left out', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-jobs-'))
  mkdirSync(join(dir, 'nested'))
  for (const f of [
    'send-email.ts',
    'nightly.ts',
    'nightly.test.ts',
    'types.d.ts',
    'notes.md',
    '_draft.ts',
  ])
    writeFileSync(join(dir, f), 'export {}\n')
  expect(jobFiles({ jobsDir: dir }).map((j) => j.name)).toEqual(['nightly', 'send-email'])
  expect(jobFiles({ jobsDir: join(dir, 'missing') })).toEqual([])
  rmSync(dir, { recursive: true, force: true })
})

test('the server entry imports each job and hands them to the handler', () => {
  const entry = jobsEntry(
    [
      { name: 'nightly', file: '/app/src/jobs/nightly.ts' },
      { name: 'send-email', file: '/app/src/jobs/send-email.ts' },
    ],
    (f) => `.${f}`,
  )
  expect(entry.imports).toEqual([
    "import { jobsHost } from '@fyrqo/jobs'",
    'import * as job0 from "./app/src/jobs/nightly.ts"',
    'import * as job1 from "./app/src/jobs/send-email.ts"',
  ])
  expect(entry.exports).toContain(
    'export const jobs = { "nightly": job0.default, "send-email": job1.default }',
  )
  expect(entry.arg).toBe(', jobs: { modules: jobs, host: jobsHost }')
  const shared = { names: { mail: 'web/mail' }, others: ['invoice'] }
  expect(jobsEntry([{ name: 'mail', file: 'mail.ts' }], (f) => f, true, shared).arg).toBe(
    ', jobs: { modules: jobs, host: jobsHost, names: {"mail":"web/mail"}, others: ["invoice"] }',
  )
  expect(jobsEntry([], (f) => f)).toEqual({ imports: [], exports: '', arg: '' })
})

test('ctx.jobs.send is typed by the jobs of src/jobs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-jobs-types-'))
  const routesDir = join(dir, 'src', 'routes')
  mkdirSync(routesDir, { recursive: true })
  const text = routeTypes(await scanRoutes(routesDir), {
    routesDir,
    outDir: join(dir, '.fyrqo', 'types'),
    jobs: [{ name: 'send-email', file: join(dir, 'src', 'jobs', 'send-email.ts') }],
  })
  expect(text).toContain("declare module 'fyrqo/jobs' {\n  interface JobRegistry {\n")
  expect(text).toContain('"send-email": M<typeof import("../../src/jobs/send-email.ts")>')
  rmSync(dir, { recursive: true, force: true })
})

test('serverless builds say what their host does with jobs', () => {
  const app = (driver?: 'memory' | 'database') => (driver ? { jobs: { driver } } : {})
  expect(serverlessJobsNotes({ adapter: adapter('vercel'), app: app() }, 0)).toEqual([])
  const vercel = serverlessJobsNotes({ adapter: adapter('vercel'), app: app() }, 2)
  expect(vercel).toHaveLength(2)
  expect(vercel[0]).toContain('memory driver on vercel')
  expect(vercel[0]).toContain('a scheduled run whose call comes late is left out')
  expect(vercel[1]).toContain('/_fyrqo/jobs/cron')
  expect(vercel[1]).toContain('CRON_SECRET')
  // With a queue of the app's own, nothing is kept in one instance's memory.
  expect(serverlessJobsNotes({ adapter: adapter('vercel'), app: app() }, 2, true)).toEqual([
    String(vercel[1]),
  ])
  const cf = serverlessJobsNotes({ adapter: adapter('cloudflare'), app: app('database') }, 1)
  expect(cf).toEqual([])
  expect(serverlessJobsNotes({ adapter: adapter('bun'), app: app() }, 3)).toEqual([])
})

test('a build for a host that starts instances by itself names the limits that do nothing there', () => {
  const note = (name: string, server: Parameters<typeof serverlessNote>[0]['server']) =>
    serverlessNote({ adapter: adapter(name), server })
  expect(note('vercel', { limits: { bodyBytes: 1 } })).toBeUndefined()
  expect(note('vercel', { limits: { requests: 5 } })).toContain('server.limits.requests: vercel')
  expect(note('cloudflare', { queue: 1, limits: { connections: 5 } })).toContain(
    'server.queue, server.limits.connections: cloudflare',
  )
  expect(note('node', { limits: { requests: 5 } })).toBeUndefined()
})

test('a build for a host without channels names those of the app', async () => {
  const { create, remove } = projects()
  const said: string[] = []
  const entries: string[] = []
  const warn = spyOn(console, 'warn').mockImplementation((line) => void said.push(String(line)))
  try {
    for (const host of ['vercel', 'netlify', 'aws-lambda', 'bun']) {
      const root = linkFyrqo(
        create({
          'fyrqo.config.ts': `export default { adapter: { name: 'fyrqo/adapters/${host}', build: async () => {} } }`,
          'src/routes/+page.tsx': 'export default () => <p>Hello</p>\n',
          'src/channels/chat.ts': `import { channel } from 'fyrqo/realtime'
export const contract = channel({ client: {}, server: {} })
`,
        }),
      )
      await buildApp(root)
      entries.push(readFileSync(join(root, 'dist/server/app.js'), 'utf8'))
    }
  } finally {
    warn.mockRestore()
    remove()
  }
  const notes = said.filter((line) => line.includes('channels:'))
  expect(notes).toHaveLength(3)
  for (const [at, host] of ['vercel', 'netlify', 'aws-lambda'].entries())
    expect(notes[at]).toContain(`chat will not work on ${host}`)
  // `ctx.channels` names that host when a call can reach nobody.
  const named = entries.map((code) => /channelsHost:\s*["'`]([\w-]+)/.exec(code)?.[1])
  expect(named).toEqual(['vercel', 'netlify', 'aws-lambda', undefined])
})

test('only an app with channels has the code of `ctx.channels`', async () => {
  const { create, remove } = projects()
  const has: boolean[] = []
  try {
    for (const files of [{}, { 'src/channels/chat.ts': 'export const join = () => {}\n' }]) {
      const page = 'export default () => <p>Hello</p>\n'
      const root = linkFyrqo(create({ 'src/routes/+page.tsx': page, ...files }))
      await buildApp(root)
      const code = readFileSync(join(root, 'dist/server/app.js'), 'utf8')
      has.push(code.includes('this server does not serve that channel'))
    }
  } finally {
    remove()
  }
  expect(has).toEqual([false, true])
})

test('fyrqo jobs send and retry only queue the job: a server runs it', async () => {
  const { create, remove } = projects()
  const root = linkFyrqo(create({ 'src/routes/+page.tsx': 'export default () => <p>Hello</p>\n' }))
  const file = join(root, 'app.db')
  const files = {
    'fyrqo.config.ts': `export default {
  data: { db: { driver: 'sqlite', path: ${JSON.stringify(file)} } }, jobs: { driver: 'database' },
}`,
    'src/jobs/receipt.ts': `import { job } from 'fyrqo/jobs'
import { writeFileSync } from 'node:fs'
export default job({ attempts: 1, run: () => writeFileSync(${JSON.stringify(join(root, 'ran'))}, '') })`,
  }
  mkdirSync(join(root, 'src/jobs'))
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text)
  const log = spyOn(console, 'log').mockImplementation(() => {})
  try {
    await buildApp(root)
    const config = await loadConfig(root, 'production')
    await jobsCommand(config, ['send', 'receipt', '{"id":"a"}'])
    await Bun.sleep(100)
    const db = new Database(file)
    const row = () => db.query('SELECT id, state, attempts FROM fyrqo_jobs').all()
    expect(row()).toEqual([{ id: expect.any(String), state: 'queued', attempts: 0 }])
    db.run("UPDATE fyrqo_jobs SET state = 'failed', attempts = 1")
    const { id } = db.query<{ id: string }, []>('SELECT id FROM fyrqo_jobs').get() ?? { id: '' }
    // A value may follow a `=`, and an option may come first.
    for (const args of [
      ['--limit=1', 'failed'],
      ['failed', '--limit', '1'],
    ]) {
      log.mockClear()
      await jobsCommand(config, args)
      expect([args, log.mock.calls.join('\n')]).toEqual([args, expect.stringContaining(id)])
    }
    const wrong = jobsCommand(config, ['failed', '--limit', 'all'])
    await expect(wrong).rejects.toThrow('--limit needs a whole number from 1')
    await jobsCommand(config, ['retry', id])
    await Bun.sleep(100)
    expect(row()).toEqual([{ id, state: 'queued', attempts: 0 }])
    expect(existsSync(join(root, 'ran'))).toBe(false)
    db.close()
  } finally {
    log.mockRestore()
    remove()
  }
})

test('fyrqo jobs lists the jobs, their options and next runs', () => {
  const data = createData({})
  const host = jobsHost({
    jobs: {
      email: job({ run: () => {} }),
      nightly: job({ schedule: '0 2 * * *', timezone: 'Europe/London', run: () => {} }),
    },
    data,
    bindings: () => undefined,
    bind: () => {},
    waitUntil: () => {},
    unvisited: (platform) => platform,
    hasDb: false,
    log: () => {},
  })
  const text = formatJobs(host, Date.UTC(2026, 0, 1, 12))
  expect(text).toContain('email  3 attempts, exponential backoff, 60000 ms timeout, 1 at a time')
  expect(text).toContain('nightly  3 attempts')
  expect(text).toContain('0 2 * * * Europe/London → next 2026-01-02T02:00:00Z')
})
