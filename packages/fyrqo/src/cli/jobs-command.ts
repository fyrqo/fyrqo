/**
 * `fyrqo jobs` (RFC 0023): the jobs of the last build, their options and next runs; `failed` lists the dead letters,
 * `retry <id>` queues one again and `send <name> [json]` queues a run, on the queue the build's driver names.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { JOBS_FAILED_LIST } from '#config/defaults'
import type { JobsHost } from '#jobs'
import { loadConfig, type ResolvedConfig } from './config.ts'
import { runCloudflareModules } from './host-modules.ts'

/** The usage line of each subcommand, for `fyrqo jobs help` and errors. */
const USAGE = `Usage: fyrqo jobs [--service name] [list | failed [--limit n] | retry <id> | send <name> [payload-json]]`

const when = (ms: number): string => new Date(ms).toISOString().replace('.000Z', 'Z')

/** The table `fyrqo jobs` prints. */
export function formatJobs(host: JobsHost, now: number): string {
  const rows = host.list(now)
  if (rows.length === 0) return '  no jobs (src/jobs/<name>.ts)'
  return rows
    .map((j) => {
      const schedule = j.schedule
        ? `  ${j.schedule}${j.timezone ? ` ${j.timezone}` : ''} → next ${j.next === undefined ? 'never' : when(j.next)}`
        : ''
      return `  ${j.name}  ${j.attempts} attempts, ${j.backoff} backoff, ${j.timeout} ms timeout, ${j.concurrency} at a time${schedule}`
    })
    .join('\n')
}

/** What the CLI can't reach for a driver: each process's memory, or a Worker's bindings. */
function unreachable(driver: string): string | undefined {
  if (driver === 'memory')
    return "the memory driver keeps each server process's jobs in that process: the CLI can't see them (jobs.driver: 'database' shares them)"
  if (driver === 'cloudflare-queues')
    return 'the cloudflare-queues driver keeps its dead letters in the Worker (data.db): read them with ctx.jobs.failed() in a route'
  return undefined
}

/** The words of a command line, and its `--name value` and `--name=value` flags. */
function words(args: string[]): { words: string[]; flags: Map<string, string> } {
  const out: string[] = []
  const flags = new Map<string, string>()
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? ''
    const [, name, inline] = /^(--[a-z][\w-]*)(?:=(.*))?$/is.exec(a) ?? []
    if (name) flags.set(name, inline ?? args[++i] ?? '')
    else if (a !== '--') out.push(a)
  }
  return { words: out, flags }
}

/** Runs `fyrqo jobs …` against the build in `config.outDir`. */
export async function jobsCommand(config: ResolvedConfig, args: string[]): Promise<void> {
  if (!config.service && Object.keys(config.services).length) {
    const {
      words: [command = 'list'],
      flags,
    } = words(args)
    const selected = flags.get('--service')
    const names = Object.keys(config.services)
    if (flags.has('--service') && (!selected || !names.includes(selected)))
      throw new Error(`Choose --service ${names.join(' or ')}.`)
    if (command !== 'list' && !selected && names.length > 1)
      throw new Error('Specify --service <name> for a single job queue.')
    for (const name of selected ? [selected] : names) {
      console.log(`${name}:`)
      const dir = join(config.outDir, name, 'server')
      if (!existsSync(join(dir, 'entry.js'))) {
        const message = `No build found for ${name}. Run fyrqo build ${name} first.`
        if (selected || command !== 'list' || names.length === 1) throw new Error(message)
        console.log(`  ${message}`)
        continue
      }
      await jobsCommand(await loadConfig(config.root, config.stage, {}, name), args)
    }
    return
  }
  const entry = join(config.outDir, 'server', 'entry.js')
  if (!existsSync(entry)) throw new Error('No build found. Run `fyrqo build` first.')
  runCloudflareModules(config)
  const mod: { handler?: { jobs?: JobsHost } } = await import(entry)
  const host = mod.handler?.jobs
  const {
    words: [sub = 'list', ...rest],
    flags,
  } = words(args)
  if (sub === 'list') {
    console.log(host ? formatJobs(host, Date.now()) : '  no jobs (src/jobs/<name>.ts)')
    return
  }
  if (!host) throw new Error('This app has no jobs (src/jobs/<name>.ts).')
  const cannot = unreachable(host.driver)
  if (cannot && sub !== 'help') throw new Error(`fyrqo jobs ${sub}: ${cannot}`)
  // A server runs what is queued here: this terminal may have neither the secrets nor the time for it.
  host.queueOnly()
  const jobs = host.client({ env: {} })
  if (sub === 'failed') {
    const limit = Number(flags.get('--limit') ?? JOBS_FAILED_LIST)
    if (!Number.isSafeInteger(limit) || limit < 1)
      throw new Error('--limit needs a whole number from 1')
    const failed = await jobs.failed(limit)
    if (failed.length === 0) console.log('  no dead letters')
    for (const f of failed)
      console.log(
        `  ${f.id}  ${f.name}  ${f.attempts} attempts, failed ${when(f.failedAt)}: ${f.error}`,
      )
    return
  }
  if (sub === 'retry' && rest[0]) {
    const ok = await jobs.retry(rest[0])
    if (!ok) throw new Error(`fyrqo jobs retry: no dead letter ${rest[0]}`)
    console.log(`  queued ${rest[0]} again`)
    return
  }
  if (sub === 'send' && rest[0]) {
    const payload: unknown = rest[1] === undefined ? undefined : JSON.parse(rest[1])
    console.log(`  queued ${await jobs.send(rest[0], payload)}`)
    return
  }
  console.log(USAGE)
  if (sub !== 'help') process.exitCode = 1
}
