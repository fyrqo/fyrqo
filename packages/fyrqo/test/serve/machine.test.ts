import { expect, test } from 'bun:test'
import { listedCpus, machine } from '../../src/serve/hosts/machine.ts'

const stat = (...cpus: number[][]): string =>
  ['cpu  0 0 0 0', ...cpus.map((times, i) => `cpu${i} ${times.join(' ')}`), 'intr 5'].join('\n')

/** A machine whose files a test writes. */
function files(start: Record<string, string>) {
  const all = new Map(Object.entries(start))
  const set = (more: Record<string, string>): void => {
    for (const [file, text] of Object.entries(more)) all.set(file, text)
  }
  return { set, read: (file: string) => all.get(file) }
}

test('a list of processors as the system writes it', () => {
  expect([...listedCpus('0-2,8,10-11')]).toEqual([0, 1, 2, 8, 10, 11])
})

test('the processors that the server may use count, without work of a lower priority', () => {
  const idle = [0, 0, 0, 0, 0, 0, 0, 0]
  const { set, read } = files({
    '/proc/stat': stat(idle, idle, idle),
    '/proc/self/status': 'Name:\tbun\nCpus_allowed_list:\t0-1\n',
  })
  const look = machine(read)
  // user nice system idle iowait irq softirq steal. The third one is busy, and not the server's.
  set({ '/proc/stat': stat([50, 0, 20, 10, 10, 0, 5, 5], [0, 60, 0, 40], [100, 0, 0, 0]) })
  expect(look().cpu).toEqual({ share: 0.4, cores: 2 })
  // Since the last look, not since the start.
  set({ '/proc/stat': stat([150, 0, 20, 10, 10, 0, 5, 5], [100, 60, 0, 40], [100, 0, 0, 0]) })
  expect(look().cpu?.share).toBe(1)
})

test('in a container its limits count, and files that the system can drop from the memory do not', () => {
  const group = '/sys/fs/cgroup/app'
  const idle = [0, 0, 0, 0]
  const { set, read } = files({
    '/proc/self/cgroup': '0::/app\n',
    '/proc/stat': stat(idle, idle),
    '/proc/meminfo': 'MemTotal: 1000 kB\nMemFree: 10 kB\nMemAvailable: 600 kB\n',
    [`${group}/cpu.max`]: '50000 100000\n',
    [`${group}/cpu.stat`]: 'usage_usec 0\n',
    [`${group}/memory.max`]: '1000\n',
    [`${group}/memory.current`]: '900\n',
    [`${group}/memory.stat`]: 'anon 500\ninactive_file 200\n',
  })
  const look = machine(read)
  set({
    '/proc/stat': stat([25, 0, 0, 75], [0, 0, 0, 100]),
    // More than half a processor could have done by now.
    [`${group}/cpu.stat`]: 'usage_usec 60000000\n',
  })
  expect(look()).toEqual({ cpu: { share: 1, cores: 0.5 }, memory: 0.7 })
  // The machine itself is fuller than the container.
  set({ '/proc/meminfo': 'MemTotal: 1000 kB\nMemAvailable: 50 kB\n' })
  expect(look().memory).toBeCloseTo(0.95)
})

test('without files to read, the runtime tells of the processors', async () => {
  const look = machine(() => undefined)
  await Bun.sleep(300)
  const { cpu } = look()
  expect(cpu?.cores).toBeGreaterThan(0)
  expect(cpu?.share).toBeGreaterThanOrEqual(0)
  expect(cpu?.share).toBeLessThanOrEqual(1)
})
