import { describe, expect, test } from 'bun:test'
import { cpuList, options, split } from './bench-runtimes.ts'
import { busyTicks, memoryKiB } from './process-usage.ts'
import { type Answer, differences, keptByDuoryn, keptByRust } from './runtimes-servers.ts'

describe('the options', () => {
  test('without any, everything is measured and written', () => {
    const o = options([], 12)
    expect(o).toMatchObject({ rounds: 5, seconds: 4, warmUp: 5, connections: 64, build: true })
    expect(o.runtimes).toEqual(['bun', 'node', 'deno', 'rust', 'duoryn'])
    expect(o.cpus).toEqual({ server: '0-3', upstream: '4-5', load: '6-11' })
    expect(o.out).toEndWith('benchmarks/runtimes.json')
  })

  test('a part or a short run writes nothing unless it is told where', () => {
    expect(options(['--quick'], 12)).toMatchObject({ rounds: 1, seconds: 0.5, out: undefined })
    expect(options([], 12).open).toEqual([1000, 10_000])
    expect(options(['--open', ''], 12).open).toEqual([])
    expect(options(['--open', '50'], 12).open).toEqual([50])
    expect(options(['--quick', '--rounds', '2'], 12).rounds).toBe(2)
    const part = options(['--runtimes', 'rust,bun', '--routes', 'rows'], 12)
    expect(part).toMatchObject({ runtimes: ['bun', 'rust'], routes: ['rows'], out: undefined })
    expect(options(['--quick', '--out', '/tmp/x.json'], 12).out).toBe('/tmp/x.json')
  })

  test('the machine is described from outside', () => {
    const o = options(['--server-cpus', '0,2', '--machine', 'a laptop'], 16)
    expect(o.cpus).toEqual({ server: '0,2', upstream: '5-6', load: '7-15' })
    expect(o.machine).toBe('a laptop')
    expect(options([], 12).machine).toBeUndefined()
    const all = ['--server-cpus', '0', '--upstream-cpus', '1', '--load-cpus', '1']
    expect(options(all, 2).cpus).toEqual({ server: '0', upstream: '1', load: '1' })
  })

  test('what makes no sense is refused', () => {
    expect(() => options(['--runtimes', 'bun,perl'], 12)).toThrow('"perl" is none of bun')
    expect(() => options(['--rounds', '0'], 12)).toThrow('--rounds takes a number above 0')
    expect(() => options(['--fast'], 12)).toThrow('--fast')
    expect(() => split(2)).toThrow('too few')
    expect(() => cpuList('3-1')).toThrow('no list of processors')
  })
})

test('a list of processors', () => {
  expect(cpuList('0-3,6')).toEqual([0, 1, 2, 3, 6])
  expect(cpuList('5')).toEqual([5])
})

test("reads Linux's counters", () => {
  const stat = `cpu  500 0 0 0 0 0 0 0 0 0
cpu0 10 1 20 900 50 2 3 70 0 0
cpu1 5 0 5 900 0 0 0 0 0 0
cpu10 7 0 0 900 0 0 0 0 0 0
intr 1`
  expect(busyTicks(stat, [0])).toBe(36)
  expect(busyTicks(stat, [0, 1])).toBe(46)
  expect(() => busyTicks(stat, [2])).toThrow('no processor 2')
  expect(memoryKiB('Rss:  900 kB\nPss:  512 kB\nPss_Anon:  100 kB\n')).toBe(512)
  expect(memoryKiB('')).toBe(0)
})

describe('the servers have to answer the same', () => {
  const answer = (part: Partial<Answer> = {}): Map<string, Answer> =>
    new Map([['rows', { status: 200, type: 'text/html', body: '<b>row 1</b>', ...part }]])

  test('status, type and body', () => {
    expect(differences(answer(), answer(), 'rust (bare)')).toEqual([])
    expect(differences(answer(), answer({ status: 404 }), 'x')).toEqual([
      'x, rows: status 404, not 200',
    ])
    expect(differences(answer(), answer({ type: 'text/plain' }), 'x')).toEqual([
      'x, rows: type "text/plain", not "text/html"',
    ])
    expect(differences(answer(), answer({ body: '<b>row 2</b>' }), 'x')).toEqual([
      'x, rows: at character 7 "<b>row 2</b>", not "<b>row 1</b>"',
    ])
    expect(differences(answer(), answer({ body: '<b>row 1</b>\n' }), 'x')).toHaveLength(1)
    expect(differences(answer(), new Map(), 'x')).toEqual(['x, rows: no answer'])
  })
})

test('reads from a build what stays JavaScript', () => {
  const rust = `  rust: 2 pieces of code can't be compiled and stay JavaScript, which Bun runs beside the server:
  rust:   src/routes/rows/+page.tsx:11 loader: \`.push()\` is not portable.
  rust:   src/routes/script/+server.ts:7 Object.fromEntries(x): \`Object.fromEntries()\` is not portable.`
  expect(keptByRust(rust)).toEqual(['rows', 'script'])
  expect(keptByRust('  rust: cargo build --release')).toEqual([])
  const duoryn = `  Duoryn answers GET /hello, and sends the files of the app
  JavaScript answers
  /rows: a page
  /script: line 7: Duoryn has no form for this: \`Object.fromEntries\`.
  /upstream: line 7: \`fetch()\``
  expect(keptByDuoryn(duoryn)).toEqual(['script', 'upstream'])
})
