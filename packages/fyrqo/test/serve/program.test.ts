/**
 * A program beside the server (RFC 0046), the server's side: when processes start and end, and what a call gets when its
 * process does not answer. The program is a script of this test; `e2e/duoryn.test.ts` has real ones.
 */
import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ENV_WORKERS } from '#config/defaults'
import { BESIDE_SHARE_ENV } from '#config/defaults-beside'
import { DUORYN_QUEUE, DUORYN_SAID } from '#config/defaults-duoryn'
import { Program, type ProgramOptions } from '#serve/program'

const dir = mkdtempSync(join(tmpdir(), 'fyrqo-program-test-'))
const made: Program[] = []
afterAll(() => {
  for (const program of made) program.close()
  rmSync(dir, { recursive: true, force: true })
})

const SCRIPT = `#!${process.execPath}\n${readFileSync(join(import.meta.dir, 'program-script.mjs'), 'utf8')}`
const file = join(dir, 'program.mjs')
writeFileSync(file, SCRIPT)
chmodSync(file, 0o755)

function start(options: Partial<ProgramOptions> = {}): Program {
  const program = new Program({
    file,
    language: 'Duoryn',
    settings: 'duoryn',
    timeLimit: 5000,
    processes: 3,
    ...options,
  })
  made.push(program)
  return program
}
const call = (program: Program, unit: string, ...args: unknown[]): Promise<unknown> =>
  program.call(unit, unit, args, args.length)
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))
/** Waits until `is` holds, for as long as a busy machine may need. */
async function until(is: () => boolean): Promise<void> {
  for (let i = 0; i < 500 && !is(); i++) await sleep(10)
  expect(is()).toBe(true)
}

/**
 * For the tests that need what a program wrote to standard error. The test runner of Bun 1.4 loses that in about one of
 * a hundred runs: the system has it, and nobody fetches it. A server on Bun 1.4 has it each time, and so has Bun 1.5.
 */
const MAY_LOSE = { retry: Bun.semver.satisfies(Bun.version, '<1.5.0') ? 3 : 0 }

describe.skipIf(process.platform === 'win32')('a program', () => {
  test('starts with the first call, and answers the next ones with the same process', async () => {
    const program = start()
    expect(program.pids).toEqual([])
    const pid = await call(program, 'pid')
    expect(await call(program, 'pid')).toBe(pid)
    expect(program.pids).toEqual([Number(pid)])
  })

  test('gets the arguments as JSON, a missing one as null, of any size', async () => {
    const program = start()
    expect(await program.call('echo', 'echo', [{ a: 'line\nbreak' }, undefined], 3)).toEqual([
      { a: 'line\nbreak' },
      null,
      null,
    ])
    const large = 'ä'.repeat(1_500_000)
    expect(await call(program, 'echo', large)).toEqual([large])
    await expect(call(program, 'echo', 'x'.repeat(34_000_000))).rejects.toThrow(
      'echo: the call takes 34000007 bytes as JSON, and one call can have 33554432',
    )
    expect(await call(program, 'echo', 1)).toEqual([1])
  })

  test('gets the calls of one turn in one write, also those of several requests', async () => {
    const program = start({ processes: 1 })
    // What a call takes is known after a few.
    for (let i = 0; i < 40; i++) await call(program, 'echo', i)
    // As requests come: each in a callback of its own, before the turn ends.
    const request = async (n: number): Promise<unknown> => {
      await new Promise((begun) => setImmediate(begun))
      return call(program, 'echo', n)
    }
    const write = spyOn(Socket.prototype, 'write')
    // On a busy machine a call may just have taken long. Then the next ones do not wait behind it, as they should not.
    let fewest = 4
    try {
      for (let round = 0; round < 50 && fewest > 1; round++) {
        write.mockClear()
        expect(await Promise.all([1, 2, 3, 4].map(request))).toEqual([[1], [2], [3], [4]])
        fewest = Math.min(fewest, write.mock.calls.length)
      }
      expect(fewest).toBe(1)
    } finally {
      write.mockRestore()
    }
  })

  test('has more processes while all are busy, up to the limit, and one after a while', async () => {
    const program = start({ idle: 100 })
    const pids = await Promise.all(Array.from({ length: 12 }, () => call(program, 'slow', 100)))
    expect(new Set(pids).size).toBe(3)
    await until(() => program.pids.length === 1)
    await sleep(250)
    expect(program.pids.length).toBe(1)
    const none = start({ idle: 50, stays: false })
    await call(none, 'pid')
    await until(() => none.pids.length === 0)
    expect(await call(none, 'echo', 2)).toEqual([2])
  })

  test('has its part of the limit of the whole server, and at least one process', async () => {
    const most = async (name: string, value: string, processes?: number): Promise<number> => {
      const before = process.env[name]
      process.env[name] = value
      const program = start({ processes })
      if (before === undefined) delete process.env[name]
      else process.env[name] = before
      const pids = Array.from({ length: 12 }, () => call(program, 'slow', 60))
      return new Set(await Promise.all(pids)).size
    }
    expect(await most(ENV_WORKERS, '2', 6)).toBe(3)
    expect(await most(ENV_WORKERS, '8', 6)).toBe(1)
    // Beside a Rust server, which says how many there are and among how many it is.
    expect(await most(BESIDE_SHARE_ENV, '6/3')).toBe(2)
    expect(await most(BESIDE_SHARE_ENV, '6/3', 9)).toBe(3)
    expect(await most(BESIDE_SHARE_ENV, '1/3')).toBe(1)
  })

  test(
    'that stops takes only its own call with it, and the call is not made again',
    async () => {
      const program = start({ processes: 2 })
      const [stopped, slow] = await Promise.allSettled([
        call(program, 'stop'),
        call(program, 'slow', 50),
      ])
      expect(slow.status).toBe('fulfilled')
      expect(stopped).toMatchObject({
        status: 'rejected',
        reason: {
          name: 'DuorynError',
          failed: true,
          message: 'app.duo:3: list index 7 outside range\n  called from app.duo:9',
        },
      })
      await expect(call(program, 'quit')).rejects.toMatchObject({
        message: 'quit ended its process with the status 3',
        failed: true,
      })
      expect(await call(program, 'echo', 1)).toEqual([1])
    },
    MAY_LOSE,
  )

  test('gives the reason of an error, and refuses a number that JavaScript would round', async () => {
    const program = start()
    await expect(call(program, 'raw', '!"few"')).rejects.toMatchObject({
      name: 'DuorynError',
      failed: false,
      message: 'few',
    })
    await expect(call(program, 'raw', '=[9007199254740993]')).rejects.toThrow(
      new RangeError(
        'the Int 9007199254740993 does not fit into a number of JavaScript, let the function return it as a Text',
      ),
    )
    await expect(call(program, 'raw', '=0.12345678901234567891')).rejects.toThrow('the Decimal')
    // Not in a text, and not when it is exact.
    expect(await call(program, 'raw', '=["9007199254740993",9007199254740992]')).toEqual([
      '9007199254740993',
      2 ** 53,
    ])
  })

  test('that takes too long is stopped, and the error names the setting', async () => {
    const program = start({ timeLimit: 200, processes: 1 })
    const late = call(program, 'forever')
    const next = call(program, 'echo', 1)
    await expect(late).rejects.toThrow(
      'forever did not end within 200 ms, and was stopped (`duoryn.timeLimit`)',
    )
    // The one that waited has its own time, in a new process.
    expect(await next).toEqual([1])
  })

  test('has a limit of calls that wait', async () => {
    const program = start({ processes: 1 })
    const all = await Promise.allSettled(
      Array.from({ length: DUORYN_QUEUE + 5 }, () => call(program, 'echo')),
    )
    const refused = all.filter((one) => one.status === 'rejected')
    expect(refused).toHaveLength(5)
    expect(refused[0]?.reason.message).toBe(
      'echo: 1000 calls of Duoryn functions wait already, with at most 1 at the same time (`duoryn.processes`)',
    )
  })

  test('that is ended fails each call: the one it has, the one that waits and a later one', async () => {
    const program = start({ processes: 1 })
    await call(program, 'pid')
    const both = Promise.allSettled([call(program, 'forever'), call(program, 'echo', 1)])
    program.close()
    expect((await both).map(({ status }) => status)).toEqual(['rejected', 'rejected'])
    await expect(call(program, 'echo', 1)).rejects.toThrow('was ended')
    await until(() => program.pids.length === 0)
    // Also when it ends before its first process is there.
    const early = start()
    const first = call(early, 'echo', 1)
    early.close()
    await expect(first).rejects.toThrow('was ended')
    await until(() => early.pids.length === 0)
  })

  test(
    'writes to standard error for the one that wrote it, not for the next that stops',
    async () => {
      const log = spyOn(console, 'error').mockImplementation(() => {})
      try {
        const program = start({ processes: 1 })
        await call(program, 'warn')
        await expect(call(program, 'stop')).rejects.toThrow(/^app\.duo:3/)
        expect(log.mock.calls.flat()).toEqual(['careful'])
      } finally {
        log.mockRestore()
      }
    },
    MAY_LOSE,
  )

  test(
    'that writes a lot shows it all, and the reason of its stop is the end of it',
    async () => {
      const log = spyOn(console, 'error').mockImplementation(() => {})
      try {
        const program = start({ processes: 1 })
        const error: unknown = await call(program, 'flood', 40_000).catch((e: unknown) => e)
        const { message } = error instanceof Error ? error : new Error('no error')
        expect(message).toEndWith(
          '\napp.duo:3: list index 7 outside range\n  called from app.duo:9',
        )
        expect(message.length).toBeLessThanOrEqual(DUORYN_SAID)
        const all = [...log.mock.calls.flat(), message].join('\n').split('\n')
        expect(all.slice(0, -2)).toEqual(Array.from({ length: 40_000 }, (_, i) => `line ${i}`))
      } finally {
        log.mockRestore()
      }
    },
    MAY_LOSE,
  )

  test(
    'that leaves one of its own behind is over all the same',
    async () => {
      const program = start({ processes: 1 })
      const begun = Date.now()
      await expect(call(program, 'leave')).rejects.toThrow(/^app\.duo:3/)
      expect(await call(program, 'echo', 1)).toEqual([1])
      expect(Date.now() - begun).toBeLessThan(4000)
    },
    MAY_LOSE,
  )

  test('that never ends to write is stopped at its time', async () => {
    let shown = 0
    const log = spyOn(console, 'error').mockImplementation((text: string) => {
      shown += text.length
    })
    try {
      const program = start({ processes: 1, timeLimit: 500 })
      await expect(call(program, 'shout')).rejects.toThrow('shout did not end within 500 ms')
      expect(await call(program, 'echo', 1)).toEqual([1])
      expect(shown).toBeGreaterThan(DUORYN_SAID)
    } finally {
      log.mockRestore()
    }
  })

  test(
    'that cannot start says why, and the next call tries again',
    async () => {
      const missing = start({ file: join(dir, 'none') })
      await expect(call(missing, 'pid')).rejects.toThrow(
        "The program with the app's Duoryn functions did not start:",
      )
      const broken = join(dir, 'broken')
      writeFileSync(broken, '#!/bin/sh\necho "no memory" >&2\nexit 1\n')
      chmodSync(broken, 0o755)
      const program = start({ file: broken })
      await expect(call(program, 'pid')).rejects.toThrow('did not start: no memory')
      // For another processor: Bun throws, and Node has an event.
      writeFileSync(broken, Buffer.from('7f454c46020101000000000000000000', 'hex'))
      await expect(call(program, 'pid')).rejects.toThrow(/did not start: .*ENOEXEC/)
      writeFileSync(broken, SCRIPT)
      expect(await call(program, 'echo', 3)).toEqual([3])
    },
    MAY_LOSE,
  )

  /** Notes the calls that run. Before: both processes are there, and the function is known as a short one. */
  async function notes(program: Program, name: string) {
    const path = join(dir, name)
    const note = (id: number, ms = 0) => call(program, 'note', path, id, ms)
    await Promise.all([call(program, 'slow', 150), call(program, 'slow', 150)])
    expect(program.pids).toHaveLength(2)
    for (let id = -60; id < 0; id += 2) await Promise.all([note(id), note(id + 1)])
    const ran = () =>
      readFileSync(path, 'utf8')
        .split('\n')
        .filter((id) => id && !id.startsWith('-'))
        .map(Number)
        .sort((a, b) => a - b)
    return { note, ran }
  }

  test('that takes long has no short calls behind it for long, and none runs twice', async () => {
    const program = start({ processes: 2 })
    const { note, ran } = await notes(program, 'long')
    const ids = Array.from({ length: 40 }, (_, id) => id)
    const long = note(ids.length, 2000)
    const from = performance.now()
    expect(await Promise.all(ids.map((id) => note(id)))).toEqual(ids)
    expect(performance.now() - from).toBeLessThan(1500)
    expect(await long).toBe(ids.length)
    expect(ran()).toEqual([...ids, ids.length])
    // It takes calls again.
    expect(await Promise.all([note(100), note(101), note(102)])).toEqual([100, 101, 102])
  })

  test(
    'that stops or never ends fails one call, and those behind it run once',
    async () => {
      const program = start({ processes: 2, timeLimit: 300 })
      const { note, ran } = await notes(program, 'once')
      const stops = 'app.duo:3: list index 7 outside range'
      let next = 0
      const caller = async () => {
        while (next < 3000) {
          const id = next++
          if (id % 200 === 50) await expect(call(program, 'stop')).rejects.toThrow(stops)
          if (id % 1000 === 70)
            await expect(call(program, 'forever')).rejects.toThrow('did not end within 300 ms')
          expect(await note(id)).toBe(id)
        }
      }
      await Promise.all(Array.from({ length: 40 }, caller))
      expect(ran()).toEqual(Array.from({ length: next }, (_, id) => id))
    },
    { timeout: 30_000, ...MAY_LOSE },
  )

  test('leaves no socket behind, and does not keep the server alive', async () => {
    const sockets = join(dir, 'tmp')
    const script = join(dir, 'server.ts')
    writeFileSync(
      script,
      `import { readdirSync } from 'node:fs'
import { program } from ${JSON.stringify(Bun.resolveSync('#serve/program', import.meta.dir))}
const it = program({ file: ${JSON.stringify(file)}, language: 'Duoryn', settings: 'duoryn', timeLimit: 0 })
console.log(await it.call('echo', 'echo', [1], 1), readdirSync(process.env.TMPDIR), it.pids[0])
`,
    )
    mkdirSync(sockets)
    const run = Bun.spawnSync([process.execPath, script], {
      env: { ...process.env, TMPDIR: sockets },
      timeout: 20_000,
    })
    const [, pid] = /^\[ 1 \] \[\] (\d+)\n$/.exec(run.stdout.toString()) ?? []
    expect(run.exitCode, run.stderr.toString()).toBe(0)
    expect(readdirSync(sockets)).toEqual([])
    // The process is gone too: its socket has ended.
    const lives = (): boolean => {
      try {
        return process.kill(Number(pid), 0)
      } catch {
        return false
      }
    }
    await until(() => !lives())
  })
})
