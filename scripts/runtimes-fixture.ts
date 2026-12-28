/** Small results of the runtime comparison, for the tests of what reads them. */
import type { Comparison, Round } from './runtimes-data.ts'

export const round = (part: Partial<Round> = {}): Round => ({
  rps: 100_000,
  p50: 0.5,
  p99: 2.25,
  p999: 12.4,
  cpu: 38.2,
  memory: 210.4,
  errors: 0,
  ...part,
})

export const comparison: Comparison = {
  schema: 2,
  fyrqo: { version: '0.32.0', commit: '98bf6fd72'.padEnd(40, '0'), ahead: 13 },
  date: '2026-12-28',
  machine: {
    name: 'a virtual machine',
    processor: 'Test 1',
    system: 'linux-x64',
    cpus: 12,
    serverCpus: 4,
    memoryMiB: 15_007,
  },
  tools: { bun: '1.5.0', rust: '1.101.0' },
  settings: {
    rounds: 1,
    seconds: 5,
    warmUp: 2,
    connections: 64,
    upstreamConnections: 256,
    upstreamDelayMs: 5,
    openEveryMs: 4000,
  },
  results: [
    { runtime: 'bun', route: 'hello', kind: 'fyrqo', rounds: [round({ rps: 80_123 })] },
    { runtime: 'bun', route: 'hello', kind: 'bare', rounds: [round({ rps: 178_400, cpu: 21 })] },
    { runtime: 'rust', route: 'hello', kind: 'fyrqo', rounds: [round({ rps: 121_900, cpu: 30 })] },
    { runtime: 'rust', route: 'hello', kind: 'bare', rounds: [round({ rps: 190_000, cpu: 20 })] },
    {
      runtime: 'rust',
      route: 'rows',
      kind: 'fyrqo',
      rounds: [round({ rps: 9_876, memory: 9.44 })],
    },
    { runtime: 'rust', route: 'script', kind: 'fyrqo', rounds: [round({ rps: 60_000, cpu: 40 })] },
  ],
  beside: [{ runtime: 'rust', open: 10_000, rounds: [round({ rps: 45_000, cpu: 55 })] }],
}
