import { expect, test } from 'bun:test'
import { processAllowance } from '../../src/config/index.ts'
import { frontGate, frontLog, frontWaiting, frontWorkers } from '../../src/serve/hosts/duoryn.ts'

test('the processors say how many requests a server in Duoryn computes at once', () => {
  // `crates/fyrqo-server/src/beside/front.rs` has the same. A container may have a part of a processor.
  for (const [cores, workers] of [
    [0.5, 8],
    [1, 8],
    [2, 16],
    [2.5, 20],
    [3, 24],
    [4, 32],
    [16, 128],
    [128, 1024],
    [16_384, 65_536],
  ] as const)
    expect(frontWorkers(cores), `${cores}`).toBe(workers)
})

test('the memory and the processes say how many requests may wait in a server in Duoryn', () => {
  // `crates/fyrqo-server/src/beside/front.rs` has the same.
  const gb = 2 ** 30
  const any = Number.POSITIVE_INFINITY
  for (const [memory, processes, waiting] of [
    [0, any, 256],
    [gb / 8, any, 256],
    [gb / 2, any, 994],
    [gb, any, 1988],
    [64 * gb, any, 127_258],
    [4096 * gb, any, 772_000],
    [64 * gb, 4096, 2048],
    [64 * gb, 100, 256],
  ] as const)
    expect(frontWaiting(memory, processes), `${memory} ${processes}`).toBe(waiting)
})

test('the processes are the least of what the user, the machine and a container allow', () => {
  const limits = (user: string) =>
    `Limit                     Soft Limit           Hard Limit           Units     \nMax processes             ${user}               191841               processes \n`
  const files = (all: Record<string, string>) => (file: string) => all[file]
  const machine = { '/proc/sys/kernel/pid_max': '4194304\n' }
  const some = { ...machine, '/proc/self/limits': limits('191840') }
  expect(processAllowance([], files({}))).toBe(Number.POSITIVE_INFINITY)
  expect(processAllowance([], files(some))).toBe(191_840)
  expect(
    processAllowance([], files({ ...machine, '/proc/self/limits': limits('unlimited') })),
  ).toBe(4_194_304)
  const groups = { '/a/pids.max': 'max\n', '/a/b/pids.max': '2048\n' }
  expect(processAllowance(['/a', '/a/b'], files({ ...some, ...groups }))).toBe(2048)
})

test('a server in Duoryn hears what new requests wait by', () => {
  // `crates/fyrqo-server/src/beside/front.rs` has the same.
  const gate = (more: Parameters<typeof frontGate>[0]) => Object.values(frontGate(more))
  expect(gate({})).toEqual(['900\n5000\n0\n1', '250'])
  expect(gate({ reserve: 0 })).toEqual(['', '250'])
  expect(
    gate({
      reserve: 0.05,
      reserveInterval: 100,
      queue: 20,
      queueTime: 300,
      retryAfter: 7,
      health: { path: '/up' },
      metrics: true,
    }),
  ).toEqual(['950\n300\n20\n7\n/up\n/_fyrqo/ready\n/_fyrqo/metrics', '25'])
})

test('it hears what the log has', () => {
  // `crates/fyrqo-server/src/beside/front.rs` has the same.
  expect(frontLog({})).toBe('')
  expect(frontLog({ logs: false })).toBe('')
  expect(frontLog({ logs: { production: false, preview: true } })).toBe('')
  expect(frontLog({ logs: true })).toStartWith('json\ntoken\n')
  const own = frontLog({ logs: { format: 'text', redact: ['Email'] } })
  expect(own).toStartWith('text\n')
  expect(own).toEndWith('\nemail')
})
