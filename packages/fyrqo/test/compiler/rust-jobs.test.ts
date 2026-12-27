import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  compileRustApp,
  emitModule,
  PortableError,
  scanModule,
} from '../../src/compiler/rust/index.ts'

const emitJob = (source: string): string => {
  const scan = scanModule('/app/src/jobs/email.ts', 'src/jobs/email.ts', source)
  return emitModule(scan, { resolve: () => undefined })
}

test('a job ends all sessions of a person', () => {
  const code = emitJob(`
    import { job } from 'fyrqo/jobs'
    import { endSessions } from 'fyrqo/server'
    export default job({
      async run(ctx, payload) {
        await endSessions(ctx, payload.user)
      },
    })`)
  expect(code).toMatch(/ctx\.end_sessions_of\(&.*"user".*\)\.await\?/)
})

test('a job module becomes an async run function of the context and the payload', () => {
  const code = emitJob(`
    import { job } from 'fyrqo/jobs'
    export default job({
      retry: { attempts: 5 },
      async run(ctx, payload) {
        await ctx.kv.set('last', payload.to)
        return { attempt: ctx.job.attempt }
      },
    })`)
  expect(code).toContain(
    'pub async fn f_default(ctx: std::sync::Arc<fyrqo::Ctx>, payload: fyrqo::Value) -> fyrqo::Result<fyrqo::Value>',
  )
  expect(code).toContain('ctx.kv_set(&')
  expect(code).toContain('ctx.member("job").read("attempt")?')
})

test('ctx.jobs calls compile to the Rust context', () => {
  const scan = scanModule(
    '/app/src/routes/api/+server.ts',
    'src/routes/api/+server.ts',
    `import { json } from 'fyrqo/server'
    export async function POST(ctx) {
      const id = await ctx.jobs.send('email', { to: 'a@b.c' }, { delay: '5m' })
      const dead = await ctx.jobs.failed()
      await ctx.jobs.retry(id)
      return json({ id, dead })
    }`,
  )
  const code = emitModule(scan, { resolve: () => undefined })
  expect(code).toContain('ctx.jobs_send(&')
  expect(code).toContain('ctx.jobs_failed(&')
  expect(code).toContain('ctx.jobs_retry(&')
})

test('a job whose run is not written in the job() call is not portable', () => {
  expect(() =>
    emitJob(`import { job } from 'fyrqo/jobs'
    const run = async () => {}
    export default job({ run })`),
  ).toThrow(PortableError)
})

test('an app registers its jobs (src/jobs)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-rs-jobs-'))
  const files: Record<string, string> = {
    'src/routes/+page.tsx': 'export default function H() { return <h1>Home</h1> }',
    'src/jobs/send-email.ts':
      "import { job } from 'fyrqo/jobs'\nexport default job({ run(ctx, payload) { return payload } })",
  }
  for (const [f, s] of Object.entries(files)) {
    mkdirSync(dirname(join(root, f)), { recursive: true })
    writeFileSync(join(root, f), s)
  }
  const app = await compileRustApp({ root, srcDir: join(root, 'src') })
  expect(app.code).toMatch(
    /b = b\.job\("send-email", fyrqo::jobs::job_fn\(m_src_jobs_send_email::f_default\)\);/,
  )
  rmSync(root, { recursive: true, force: true })
})
