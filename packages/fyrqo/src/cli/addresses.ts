/**
 * Where the named apps of a project listen when one machine runs them together. An app with a `port` or a `listen`
 * of its own keeps it, the others get ports in a row. `fyrqo start` runs no two apps on one address, where a visitor
 * would get either of them; `fyrqo build` and `fyrqo doctor` say it before.
 */
import { SERVER_HOST, SERVER_PORT } from '#config/defaults'
import { type Address, addresses, addressText } from '#serve/listen'
import type { ServeOptions } from '#serve/types'
import type { ResolvedConfig } from './config.ts'
import { candidate } from './listen.ts'

/** A named app, with the server options that say where it listens. */
export interface ListeningApp {
  name: string
  server: Pick<ServeOptions, 'port' | 'host' | 'listen' | 'admin' | 'jobs'>
}

/** An address an app opens, and the option that sets it. */
interface Opened {
  name: string
  address: Address
  option: string
}

/** The app without a port that is only the project's `server.port`: the apps can't all have that one. */
export function withOwnPort(project: ResolvedConfig, app: ListeningApp): ListeningApp {
  const entry = project.services[app.name]
  const { port, ...server } = app.server
  const own = entry?.port ?? entry?.server?.port
  return own === undefined && port === project.server.port ? { name: app.name, server } : app
}

/** Whether an app opens a port and none is its own: `fyrqo start` gives it one. */
export const needsPort = ({ server }: ListeningApp): boolean =>
  server.jobs !== 'only' && server.port === undefined && !server.listen?.length

function opened(app: ListeningApp): Opened[] {
  const { name, server } = app
  if (server.jobs === 'only') return []
  let list: Address[] = []
  if (!needsPort(app))
    try {
      list = addresses({ ...server, defaultPort: SERVER_PORT, defaultHost: SERVER_HOST }).list
    } catch {
      // Not an address: the server says which when it starts.
    }
  const option = server.listen?.length ? 'server.listen' : 'port'
  const out = list.map((address) => ({ name, address, option }))
  const { admin } = server
  if (admin) {
    const tcp = list.find((a) => a.kind === 'tcp')
    const host = admin.host ?? tcp?.host ?? server.host ?? SERVER_HOST
    const address: Address = { kind: 'tcp', host, port: admin.port }
    out.push({ name, address, option: 'server.admin.port' })
  }
  return out
}

type Tcp = Extract<Address, { kind: 'tcp' }>
const hostOf = ({ host }: Tcp): string => (host === 'localhost' ? '127.0.0.1' : host)

/** Whether a listener on `a` takes the connections to `b`'s host: `::` IPv4 ones too, unless its app opens those. */
function takes(a: Tcp, b: Tcp): boolean {
  const v6 = b.host.includes(':')
  if (a.host === '0.0.0.0') return !v6
  if (a.host === '::') return v6 || !a.v6Only
  return hostOf(a) === hostOf(b)
}

/** Whether two apps would answer on one address. Port 0 is another free port each time. */
function same(a: Address, b: Address): boolean {
  if (a.kind === 'unix' || b.kind === 'unix')
    return a.kind === 'unix' && b.kind === 'unix' && a.path === b.path
  return a.port !== 0 && a.port === b.port && (takes(a, b) || takes(b, a))
}

const words = new Intl.ListFormat('en')
const listed = (values: string[]): string => words.format(new Set(values))

/** The addresses that more than one of the apps would open: what is wrong, and what to change. */
export function sharedAddresses(apps: readonly ListeningApp[]): { message: string; fix: string }[] {
  const all = apps.flatMap(opened)
  const shared = all.filter((a) => all.some((b) => a.name !== b.name && same(a.address, b.address)))
  const place = ({ address }: Opened) => (address.kind === 'tcp' ? address.port : address.path)
  return [...new Set(shared.map(place))].map((at) => {
    const group = shared.filter((a) => place(a) === at)
    const where = listed(group.map((a) => addressText(a.address)))
    const options = [...new Set(group.map((a) => a.option))].join('` or `')
    return {
      message: `${listed(group.map((a) => a.name))} can't run on one machine: they have the same address (${where})`,
      fix: `give each its own \`${options}\``,
    }
  })
}

/** What `sharedAddresses` finds in the configs of a project's apps, before they run. */
export const sharedInConfig = (
  project: ResolvedConfig,
  apps: readonly ResolvedConfig[],
): { message: string; fix: string }[] =>
  sharedAddresses(
    apps.flatMap(({ service, server }) =>
      service ? withOwnPort(project, { name: service.name, server }) : [],
    ),
  )

/** The apps, each of those without a port on the next free one from `first`. */
export function placeApps(apps: readonly ListeningApp[], first: number): ListeningApp[] {
  const taken = new Set(
    apps.flatMap(opened).flatMap(({ address }) => (address.kind === 'tcp' ? address.port : [])),
  )
  let next = 0
  return apps.map((app) => {
    if (!needsPort(app)) return app
    let port = candidate(first, next++)
    while (port !== 0 && taken.has(port)) port = candidate(first, next++)
    return { name: app.name, server: { ...app.server, port } }
  })
}
