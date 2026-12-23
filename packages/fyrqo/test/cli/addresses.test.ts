/** Where named apps listen when one machine runs them together: which have one address, and who gets which port. */
import { afterAll, describe, expect, test } from 'bun:test'
import {
  type ListeningApp,
  placeApps,
  sharedAddresses,
  sharedInConfig,
} from '../../src/cli/addresses.ts'
import { doctor } from '../../src/cli/doctor.ts'
import { loadServices } from '../../src/cli/service-run.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

/** Apps `a`, `b`… with these server options. */
const apps = (...servers: ListeningApp['server'][]): ListeningApp[] =>
  servers.map((server, i) => ({ name: 'abcd'[i] ?? '', server }))
const messages = (...servers: ListeningApp['server'][]): string[] =>
  sharedAddresses(apps(...servers)).map(({ message, fix }) => `${message}, so ${fix}`)
const ports = (first: number, ...servers: ListeningApp['server'][]): (number | undefined)[] =>
  placeApps(apps(...servers), first).map(({ server }) => server.port)

describe('ports for the apps without one', () => {
  test('in a row from the first, past the ports others have', () => {
    expect(ports(3000, {}, {}, {})).toEqual([3000, 3001, 3002])
    expect(ports(3000, {}, { port: 3001 }, {})).toEqual([3000, 3001, 3002])
    expect(ports(3000, { admin: { port: 3000 } }, { listen: ['127.0.0.1:3002'] }, {})).toEqual([
      3001,
      undefined,
      3003,
    ])
  })

  test('an app with a port of its own does not move the others', () => {
    expect(ports(3000, { port: 8080 }, {})).toEqual([8080, 3000])
  })

  test('an app that only runs jobs needs none', () => {
    expect(ports(3000, {}, { jobs: 'only' }, {})).toEqual([3000, undefined, 3001])
  })

  test('port 0 is a free port for each, and the last ports are not passed', () => {
    expect(ports(0, {}, {})).toEqual([0, 0])
    expect(ports(65_535, {}, {}, {})).toEqual([65_535, 65_534, 65_533])
  })
})

describe('apps with one address', () => {
  test('one port on hosts that overlap', () => {
    expect(messages({ port: 80 }, { port: 80 }, { port: 81 })).toEqual([
      "a and b can't run on one machine: they have the same address (0.0.0.0:80), so give each its own `port`",
    ])
    for (const [a, b] of [
      ['0.0.0.0', '127.0.0.1'],
      ['127.0.0.1', '0.0.0.0'],
      ['::', '127.0.0.1'],
      ['::1', '::'],
      ['localhost', '127.0.0.1'],
    ] as const)
      expect(messages({ port: 80, host: a }, { port: 80, host: b })).toHaveLength(1)
    for (const [a, b] of [
      ['127.0.0.1', '127.0.0.2'],
      ['0.0.0.0', '::1'],
      ['::1', '127.0.0.1'],
    ] as const)
      expect(messages({ port: 80, host: a }, { port: 80, host: b })).toEqual([])
  })

  test('listen addresses, Unix sockets and admin ports', () => {
    const both = ['0.0.0.0:80', '[::]:80']
    expect(messages({ listen: both }, { listen: both })).toEqual([
      "a and b can't run on one machine: they have the same address (0.0.0.0:80 and [::]:80), so give each its own `server.listen`",
    ])
    expect(messages({ listen: both }, { port: 80 })).toEqual([
      "a and b can't run on one machine: they have the same address (0.0.0.0:80), so give each its own `server.listen` or `port`",
    ])
    expect(messages({ listen: ['unix:/run/a'] }, { listen: ['unix:/run/a'] })).toHaveLength(1)
    expect(messages({ listen: ['unix:/run/a'] }, { listen: ['unix:/run/b'] })).toEqual([])
    const admin = { port: 9000 }
    expect(messages({ port: 1, admin }, { port: 2, admin }, { port: 3, admin })).toEqual([
      "a, b, and c can't run on one machine: they have the same address (0.0.0.0:9000), so give each its own `server.admin.port`",
    ])
    expect(
      messages({ port: 1, host: '127.0.0.1', admin }, { port: 1, host: '127.0.0.2', admin }),
    ).toEqual([])
  })

  test('none: port 0, no port yet, only jobs, an address that is none', () => {
    expect(messages({ port: 0 }, { port: 0 })).toEqual([])
    expect(messages({}, {})).toEqual([])
    expect(messages({ port: 80 }, { port: 80, jobs: 'only' })).toEqual([])
    expect(messages({ listen: ['80'] }, { listen: ['80'] })).toEqual([])
  })
})

describe('in the config, before anything runs', () => {
  const project = (config: string): string =>
    create({
      'fyrqo.config.ts': `export default ${config}`,
      ...Object.fromEntries(
        ['web', 'admin', 'api'].map((name) => [`${name}/server.ts`, 'export default {}']),
      ),
    })
  const found = async (root: string): Promise<string[]> => {
    const { app, services } = await loadServices(root, 'production')
    return sharedInConfig(app, services).map((shared) => shared.message)
  }

  test("the project's port is where the ports start, an app's own is its address", async () => {
    const entries = (web: string, admin: string) =>
      `{ server: { port: 8080 }, services: {
  web: { entry: 'web/server.ts'${web} },
  admin: { entry: 'admin/server.ts'${admin} },
  api: { entry: 'api/server.ts' },
} }`
    expect(await found(project(entries('', '')))).toEqual([])
    expect(await found(project(entries(', port: 8080', '')))).toEqual([])
    expect(await found(project(entries(', port: 81', ', server: { port: 81 }')))).toEqual([
      "web and admin can't run on one machine: they have the same address (0.0.0.0:81)",
    ])
  })

  test('`fyrqo doctor` warns', async () => {
    const root = project(`{ services: {
  web: { entry: 'web/server.ts', port: 5205 },
  admin: { entry: 'admin/server.ts' },
  api: { entry: 'api/server.ts', port: 5205 },
} }`)
    expect(await doctor(root, '1.0.0', {})).toContainEqual({
      level: 'warning',
      message: "web and api can't run on one machine: they have the same address (0.0.0.0:5205)",
      fix: 'give each its own `port`',
    })
  })
})
