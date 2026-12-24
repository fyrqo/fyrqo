/**
 * What an operator asks a server, in the parity run (RFC 0045): the health and readiness checks with `ready` in
 * `src/hooks.ts`, and the background jobs in the metrics. examples/rust-app is asked the same on both runtimes, the
 * TypeScript one behind its real server. Times differ by nature, so their values are left out.
 */
import { createServer } from '../packages/fyrqo/src/serve/server.ts'
import type { AppLike } from '../packages/fyrqo/src/serve/types.ts'

type Ask = (path: string, init?: RequestInit) => Promise<Response>

/** One status line, the head and the body of an answer. */
async function told(answer: Response): Promise<string> {
  const head = ['cache-control', 'content-type'].map((name) => {
    // Bun writes the parameter without a space.
    return `${name}: ${answer.headers.get(name)?.replace(/;\s*/g, ';').toLowerCase()}`
  })
  return [answer.status, ...head, await answer.text()].join(' | ')
}

/** The lines of the jobs in the metrics, without the values that are times. */
async function jobLines(ask: Ask): Promise<string[]> {
  const text = await (await ask('/_fyrqo/metrics')).text()
  return text
    .split('\n')
    .filter((line) => /^(?:# (?:HELP|TYPE) )?fyrqo_job/.test(line))
    .map((line) =>
      line.replace(/^(fyrqo_job_(?:last_success|duration_seconds_(?:sum|bucket)).*\}) .*$/, '$1'),
    )
}

async function script(ask: Ask): Promise<string[]> {
  const order = async (body: unknown): Promise<string> =>
    told(
      await ask('/api/operations', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
  const checks = async (): Promise<string[]> => [
    await told(await ask('/_fyrqo/health')),
    await told(await ask('/_fyrqo/ready')),
  ]
  const seen = [...(await checks()), ...(await jobLines(ask))]
  seen.push(await order({ away: true }), ...(await checks()))
  seen.push(await order({ away: false }), ...(await checks()))
  seen.push(await order({ fail: false }), await order({ fail: true }))
  let lines: string[] = []
  // One that is done, one that failed twice.
  const ended = (): boolean =>
    lines.includes('fyrqo_jobs_dead 1') &&
    lines.includes('fyrqo_job_runs_total{job="tally",result="done"} 1')
  for (let i = 0; i < 400 && !ended(); i++) {
    await Bun.sleep(20)
    lines = await jobLines(ask)
  }
  return [...seen, ...lines]
}

/** How many differences there are between `app` on the TypeScript server and the native one that `rust` asks. */
export async function compareOperations(app: AppLike, rust: Ask): Promise<number> {
  const server = createServer(app, { health: true, metrics: true })
  // A job says how it went, and `ready` why not.
  const { log, error, warn } = console
  Object.assign(console, { log() {}, error() {}, warn() {} })
  const [ts, rs] = await Promise.all([
    script((path, init) => server.fetch(new Request(`http://localhost${path}`, init))),
    script(rust),
  ]).finally(async () => {
    server.drain()
    await server.idle()
    Object.assign(console, { log, error, warn })
  })
  const problems = ts.flatMap((line, i) =>
    line === rs[i] ? [] : [`ts:   ${line}\n    rust: ${rs[i]}`],
  )
  if (rs.length !== ts.length) problems.push(`${ts.length} lines ≠ ${rs.length}`)
  if (!ts.some((line) => line.includes('check failed'))) problems.push('`ready` was never asked')
  if (!ts.includes('fyrqo_jobs_dead 1')) problems.push('the jobs did not end')
  console.log(
    `${problems.length ? '✗' : '✓'} readiness and the metrics of jobs, ${ts.length} lines${problems.length ? `\n  ${problems.join('\n  ')}` : ''}`,
  )
  return problems.length ? 1 : 0
}
