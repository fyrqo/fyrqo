import { afterAll, expect, test } from 'bun:test'
import { join } from 'node:path'
import { appArguments } from '../../src/cli/cli.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { configView } from '../../src/cli/config-view.ts'
import { bindingsFor, publicEnv, secrets } from '../../src/cli/env.ts'
import { budget, hostCapacity, scopeProperties } from '../../src/cli/resource-host.ts'
import { bytes, resourceArgs } from '../../src/cli/resource-options.ts'
import { withDeployArgs } from '../../src/serve/args.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)
const GiB = 1024 ** 3
const host = { cpu: 4, memory: 8 * GiB, disk: 100 * GiB, diskFree: 20 * GiB, tasks: 400 }

test('separate allocation and utilization, no compounded reserve', () => {
  const limits = resourceArgs(['--cpu=50%', '--memory', '4GiB', '--disk', '25%', '--usage', '90%'])
  expect(budget(limits, host)).toEqual({
    cpu: 2,
    memory: 4 * GiB,
    disk: 25 * GiB,
    target: { cpu: 1.8, memory: Math.floor(3.6 * GiB), disk: 22.5 * GiB },
  })
  expect(
    scopeProperties(
      {
        cpu: 1.5,
        memory: '2GiB',
        usage: '95%',
        cpuSet: '0,2-3',
        tasks: 20,
        swap: 'off',
        readRate: '1MiB/s',
        writeIops: 100,
      },
      host,
      '/tmp',
    ),
  ).toEqual([
    'CPUQuota=150%',
    'MemoryMax=2147483648',
    'MemoryHigh=2040109465',
    'AllowedCPUs=0 2-3',
    'TasksMax=20',
    'MemorySwapMax=0',
    'IOReadBandwidthMax=/tmp 1048576',
    'IOWriteIOPSMax=/tmp 100',
  ])
  expect(
    scopeProperties({ cpu: 'full', memory: 'full', disk: 'full', usage: 'inherit' }, host, '/tmp'),
  ).toEqual([])
  expect(() => scopeProperties({ disk: '10GiB' }, host, '/tmp')).toThrow('cannot enforce')
  expect(() => budget({ memory: '9GiB' }, host)).toThrow('exceeds')
  expect(() => budget({ tasks: 401 }, host)).toThrow('parent')
  expect(bytes('1.5MB')).toBe(1500000)
  expect(bytes('1.5MiB')).toBe(1572864)
})

test('malformed values never silently select full capacity', () => {
  for (const args of [
    ['--usage=0%'],
    ['--cpu=-1'],
    ['--memory=0GiB'],
    ['--disk=10'],
    ['--usage=101%'],
    ['--tasks=0'],
    ['--cpu-set=2-1'],
    ['--read-rate=2MiB'],
    ['--memory'],
    ['--workers=1.5'],
    ['--cpu=NaN'],
    ['--swap=99%'],
  ]) {
    expect(() => resourceArgs(args)).toThrow()
  }
  const args = [
    'one',
    '--cpu',
    '1.25',
    '--tasks',
    '20',
    'two',
    '--usage=95%',
    '--memory',
    '128MiB',
    '--workers',
    '2',
  ]
  expect(resourceArgs(['--cpu-set=0']).cpuSet).toBe('0')
  expect(appArguments(['--service=two']).names).toEqual(['two'])
  expect(appArguments(args).names).toEqual(['one', 'two'])
  expect(resourceArgs(args, { FYRQO_RESOURCE_MEMORY: '1GiB' })).toMatchObject({
    memory: '128MiB',
    workers: 2,
  })
  expect(
    resourceArgs([], { FYRQO_SERVICE_one_MEMORY: '2GiB', FYRQO_RESOURCE_MEMORY: '1GiB' }, 'one'),
  ).toEqual({ memory: '2GiB' })
})

test.skipIf(process.platform !== 'linux')(
  'nested cgroups retain fractional quotas and the tightest memory and task ceilings',
  () => {
    const values = new Map([
      ['/proc/self/cgroup', '0::/team/child'],
      ['/sys/fs/cgroup/team/cpu.max', '25000 100000'],
      ['/sys/fs/cgroup/team/child/cpu.max', 'max 100000'],
      ['/sys/fs/cgroup/team/memory.max', '1000000'],
      ['/sys/fs/cgroup/team/memory.current', '650000'],
      ['/sys/fs/cgroup/team/memory.stat', 'anon 250000\ninactive_file 400000\nactive_file 0'],
      ['/sys/fs/cgroup/team/pids.max', '64'],
      ['/sys/fs/cgroup/team/child/pids.max', '32'],
    ])
    expect(hostCapacity('.', (p) => values.get(p))).toMatchObject({
      cpu: 0.25,
      memory: 1000000,
      memoryFree: 750000,
      tasks: 32,
    })
  },
)

test('usage overrides a built reserve once, full and inherited are distinct', () => {
  for (const [value, expected] of [
    ['full', 0],
    ['inherit', 0.2],
    ['12.5%', 0.875],
  ] as const) {
    expect(withDeployArgs({ reserve: 0.2 }, ['--usage', value]).reserve).toBe(expected)
  }
  expect(() => withDeployArgs({}, ['--usage=101%'])).toThrow()
})

test('each app has its own declared environment, scan, inspection and computed build limits', async () => {
  const root = create({
    'fyrqo.config.ts': `export default {
   resources:{usage:'95%',buildJobs:1},server:{limits:{bodyBytes:2048}},
   headers:{'/':{'X-Private':'never-print-me'}},
   env:{public:{FYRQO_PUBLIC_SHARED:{}},server:{SECRET:{required:true}}},
   services:{one:{env:{public:{FYRQO_PUBLIC_ONE:{}}},server:{limits:{requestTimeout:500}}},
     two:{inherit:{env:false},env:{public:{FYRQO_PUBLIC_TWO:{}}}}}
 }`,
  })
  const one = await loadConfig(root, 'production', {}, 'one')
  const two = await loadConfig(root, 'production', {}, 'two')
  const vars = {
    FYRQO_PUBLIC_SHARED: 'public',
    FYRQO_PUBLIC_TWO: 'only2',
    FYRQO_PUBLIC_ONE: 'only1',
    FYRQO_SERVICE_one__SECRET: 'top-secret-string',
    FYRQO_SERVICE_one__FYRQO_PUBLIC_ONE: 'override',
  }
  expect(publicEnv(one.env, vars).values).toEqual({
    FYRQO_PUBLIC_SHARED: 'public',
    FYRQO_PUBLIC_ONE: 'override',
  })
  expect(publicEnv(two.env, vars).values).toEqual({ FYRQO_PUBLIC_TWO: 'only2' })
  expect(bindingsFor(two.env, vars)).toEqual({})
  expect(secrets(one.env, root, vars)).toContainEqual({
    name: 'SECRET',
    value: 'top-secret-string',
  })
  expect(one.images.jobs).toBe(1)
  expect(one.rust.jobs).toBe(1)
  expect(one.server.reserve).toBeCloseTo(0.05)
  const view = await configView(root, 'one', { resources: { usage: 'full' } })
  expect(view['resources.usage']).toEqual({ value: 'full', source: 'CLI' })
  expect(view['server.limits.requestTimeout']?.source).toBe('services.one')
  expect(view['server.limits.bodyBytes']?.source).toBe('project')
  expect(JSON.stringify(view)).not.toContain('never-print-me')
  expect(one.outDir).toBe(join(root, 'dist', 'one'))
})
