/** The Deno start command of the guide, run as it is written there, on one core and on all of them. */
import { afterAll, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import { endProcesses, RUNTIMES, serveProcess } from './processes.ts'

afterAll(endProcesses)

const guide = readFileSync(join(import.meta.dir, '../../../../docs/guide/deployment.md'), 'utf8')
/** The command, up to the server's file. */
const documented = /`(deno run [^`]*) dist\/deno\/server\.js`/.exec(guide)?.[1]?.split(' ') ?? []

const cores = availableParallelism()
/** What a one-core machine gives a process, where there is a way to ask for it. */
const ONE_CORE = Bun.which('taskset') ? [['one core', ['taskset', '-c', '0'], 1] as const] : []
const MACHINES = [['every core', [], cores] as const, ...ONE_CORE]

describe.if(process.platform === 'linux' && RUNTIMES.includes('deno'))('the start command', () => {
  test.each(MACHINES)(
    'of the guide, on %s: a thread for each',
    async (_, on, count) => {
      const server = await serveProcess(
        'deno',
        "async () => new Response('ok')",
        {},
        { run: [...on, ...documented] },
      )
      expect((await server.pids(count)).size).toBe(count)
      expect(server.log()).not.toMatch(/fail|--unstable-net/)
      server.signalAll('SIGTERM')
      expect(await server.exited).toBe(0)
    },
    30_000,
  )

  test.each(MACHINES)(
    'without `--unstable-net`, on %s: one thread',
    async (_, on, count) => {
      const run = [...on, ...documented.filter((flag) => flag !== '--unstable-net')]
      for (const options of [{}, { workers: 4 }]) {
        const server = await serveProcess('deno', "async () => new Response('ok')", options, {
          run,
        })
        expect((await server.pids(1)).size).toBe(1)
        // It says how to use the others, when there are any.
        const more = count > 1 || 'workers' in options
        expect(server.log().includes('--unstable-net')).toBe(more)
        server.signalAll('SIGTERM')
        expect(await server.exited).toBe(0)
      }
    },
    30_000,
  )
})
