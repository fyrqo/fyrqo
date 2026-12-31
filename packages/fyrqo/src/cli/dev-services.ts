/**
 * `fyrqo dev` with `services` (RFC 0031 §3, RFC 0019's decision): every service, each with its own builds, watchers,
 * live updates and errors. By default they share the dev port, each under `/<name>` (its `hosts` pick it whatever the
 * path; the first service also answers what no prefix claims); `dev.servicePorts: true` gives each a port of its own.
 * A service that fails to start is said and retried when its files change; the others run on.
 */
import { watch } from 'node:fs'
import { FORWARDED_PREFIX_HEADER } from '#config/defaults-services'
import { writeAdapterTypes } from './adapter-types.ts'
import { colour } from './colour.ts'
import type { ConfigOverrides, ResolvedConfig } from './config.ts'
import { devApp } from './dev.ts'
import { RELOAD_PATH, SERVICE_PARAM } from './dev-client.ts'
import { devHosts, inAddress } from './dev-hosts.ts'
import { type DevApp, serveDev, stopOnSignals } from './dev-serve.ts'
import { STACK_PATH } from './dev-stack.ts'
import { scheduleNotes } from './job-apps.ts'
import { candidate, movedNote } from './listen.ts'
import { loadServices, writeServicesTypes } from './service-run.ts'
import { resolveService, runApps } from './services.ts'
import { typeGenerators } from './type-generators.ts'

/** Reserve each prefix and host so requests cannot fall through to another service during startup. */
function unavailable(name: string, message: string, config: ResolvedConfig): DevApp {
  const hosts = config.services[name]?.hosts ?? []
  return {
    name,
    hosts,
    names: [...devHosts(config), ...hosts.map(inAddress)],
    prefixed: false,
    built: () => false,
    port: 0,
    portAttempts: 1,
    topic: `reload:${name}`,
    publish: () => {},
    fetch: async () =>
      new Response(`Service ${name} ${message}`, {
        status: 503,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      }),
    stop: async () => {},
  }
}

/**
 * Picks the service of a request on the shared port: by `Host`, then the one whose build has the file or whose page
 * wants its updates, then by its `/<name>` prefix, then the first.
 */
export function pickService(
  apps: readonly DevApp[],
  request: Request,
): { app: DevApp; request: Request } | undefined {
  const url = new URL(request.url)
  const host = (request.headers.get('host') ?? url.host).replace(/:\d+$/, '').toLowerCase()
  const byHost = apps.find((a) => a.hosts.some((h) => inAddress(h) === host))
  if (byHost) return { app: byHost, request }
  const { pathname } = url
  const service = [RELOAD_PATH, STACK_PATH].includes(pathname)
    ? url.searchParams.get(SERVICE_PARAM)
    : null
  const own = apps.find((a) => (service === null ? a.built(pathname) : a.name === service))
  if (own) return { app: own, request }
  for (const app of apps) {
    const prefix = `/${app.name}`
    if (pathname !== prefix && !pathname.startsWith(`${prefix}/`)) continue
    // Its routes have the prefix themselves (`admin` with `include: ['/admin']`): as in production.
    if (app.prefixed) return { app, request }
    // A second slash belongs to the path. Resolving it as a URL could replace the host.
    url.pathname = url.pathname.slice(prefix.length) || '/'
    const inner = new Request(url, request)
    inner.headers.set(FORWARDED_PREFIX_HEADER, prefix)
    return { app, request: inner }
  }
  const first = apps[0]
  return first ? { app: first, request } : undefined
}

/** Starts every service of `config` for development. */
export async function devServices(
  config: ResolvedConfig,
  port: number | undefined,
  strict: boolean,
  overrides: ConfigOverrides,
  selection?: { host?: string | undefined; names: readonly string[]; parallel: number },
): Promise<void> {
  const { root } = config
  const names = selection?.names.length ? selection.names : Object.keys(config.services)
  const generate = typeGenerators()
  // The types of all of them, first and after each rebuild: an editor open on one service sees the others' routes.
  let notes: ReadonlySet<string> | undefined
  const fail = (message: string): void => console.error(`${colour('red', '✗')} ${message}`)
  const writeTypes = async (): Promise<void> => {
    try {
      const all = await loadServices(root, 'dev', overrides, selection?.names)
      notes ??= await scheduleNotes(all.services)
      await generate(all.app)
      await writeAdapterTypes([all.app, ...all.services], (m) => console.log(`  ${m}`), fail)
      await writeServicesTypes(all.app, all.services, !selection?.names.length)
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e))
    }
  }
  await writeTypes()
  let typesTimer: ReturnType<typeof setTimeout> | undefined
  /** One after the other: two at once would write the same files. */
  let writing: Promise<void> = Promise.resolve()
  const onBuilt = (): void => {
    clearTimeout(typesTimer)
    typesTimer = setTimeout(() => {
      writing = writing.then(writeTypes)
    }, 200)
  }
  const apps = names.map((name) => unavailable(name, 'is starting', config))
  const start = async (name: string, at: number): Promise<void> => {
    try {
      apps[at] = await devApp({ root, overrides, service: name, label: name, onBuilt, generate })
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      console.error(`${colour('red', '✗')} ${name}: ${message}`)
      apps[at] = unavailable(name, `did not start: ${message}`, config)
      // Tried again when its folder changes (the start file, its routes): the others never stop for it.
      const dir = resolveService(
        root,
        { services: config.services, srcDir: config.srcDir },
        name,
      ).dir
      try {
        const w = watch(dir, { recursive: true }, () => {
          w.close()
          void start(name, at).then(() => served(at))
        })
      } catch {
        // Not watchable: a restart retries it.
      }
    }
  }
  /** Where a service's live updates go once it runs. */
  let served = (_at: number): void => {}
  stopOnSignals(apps)
  const lines: string[] = []
  if (config.dev.servicePorts) {
    // Each on its own port: its `port`, else the next after the dev port.
    let next = 1
    const servers: (ReturnType<typeof serveDev>['server'] | undefined)[] = []
    served = (at) => {
      const app = apps[at]
      const server = servers[at]
      if (app && server) app.publish = (m) => server.publish(app.topic, m)
    }
    for (const [i, app] of apps.entries()) {
      const wanted =
        config.services[app.name]?.port ?? candidate(port ?? config.port, i === 0 ? 0 : next++)
      const listening = serveDev((request) => ({ app: apps[i] ?? app, request }), wanted, {
        strict,
        attempts: config.portAttempts,
        host: selection?.host,
      })
      if (listening.moved) console.log(movedNote(wanted, listening.port))
      servers[i] = listening.server
      lines.push(`${app.name} at ${colour('cyan', listening.server.url.href)}`)
    }
  } else {
    const wanted = port ?? config.port
    const listening = serveDev((request) => pickService(apps, request), wanted, {
      strict,
      attempts: config.portAttempts,
      host: selection?.host,
    })
    if (listening.moved) console.log(movedNote(wanted, listening.port))
    const server = listening.server
    served = (at) => {
      const app = apps[at]
      if (app) app.publish = (m) => server.publish(app.topic, m)
    }
    const base = server.url.href.replace(/\/$/, '')
    for (const [i, app] of apps.entries()) {
      const hosts = app.hosts.length > 0 ? `, and for ${app.hosts.join(', ')}` : ''
      lines.push(
        `${app.name} at ${colour('cyan', `${base}/${app.name}`)}${i === 0 ? ' (and /)' : ''}${hosts}`,
      )
    }
  }
  console.log(`\n  ${colour('orange', 'fyrqo')} dev: ${names.length} services\n`)
  // Reserve in declaration order even when a later app finishes first.
  await runApps(names, selection?.parallel ?? 1, async (name, i) => {
    await start(name, i)
    served(i)
    console.log(`    ${lines[i]}`)
  })
  for (const note of notes ?? []) console.log(`\n  ${note}`)
  console.log('')
}
