/** `into` of a named app: after a build, its static files go into those of the app that has the address (RFC 0056). */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { type BuiltSite, joinSites } from '#adapters/static/join'
import { staticFolder } from '#adapters/utils/paths'
import { CACHE_IMMUTABLE } from '#config/defaults'
import { type FyrqoConfig, loadConfig, type ResolvedConfig } from './config.ts'
import { isStatic } from './languages/hosts.ts'

/** The apps that go into each app, checked: a name that is there, and no app in one that is in another itself. */
export function appsInto(services: FyrqoConfig['services']): Map<string, string[]> {
  const found = new Map<string, string[]>()
  for (const [name, { into }] of Object.entries(services ?? {})) {
    if (into === undefined) continue
    const at = `[fyrqo] services.${name}.into: '${into}'`
    if (into === name)
      throw new Error(`${at} is the app itself. Name the app that has the address.`)
    const site = services && Object.hasOwn(services, into) ? services[into] : undefined
    if (!site)
      throw new Error(`${at} is no app of this project: ${Object.keys(services ?? {}).join(', ')}.`)
    if (site.into !== undefined)
      throw new Error(
        `${at} goes into ${site.into} itself. Write \`into: '${site.into}'\` here too.`,
      )
    found.set(into, [...(found.get(into) ?? []), name])
  }
  return found
}

/** The finished build of an app, or `undefined` when it has none yet. */
function builtSite(name: string, config: ResolvedConfig): BuiltSite | undefined {
  if (!config.adapter || !isStatic(config))
    throw new Error(
      `[fyrqo] services.${name}: \`into\` is for static files, and ${name} has another adapter. Give it \`staticAdapter()\` from \`fyrqo/adapters/static\`, or let a load balancer send each path to its app.`,
    )
  const dir = staticFolder(config.outDir, config.adapter)
  const serve = join(config.outDir, 'server', 'serve.json')
  if (!existsSync(dir) || !existsSync(serve)) return undefined
  const files = config.server.static
  return {
    name,
    dir,
    client: join(config.outDir, 'client'),
    serve,
    immutable: {
      prefix: files?.immutablePrefix ?? config.assetsPrefix,
      cacheControl: files?.immutableCacheControl ?? CACHE_IMMUTABLE,
    },
  }
}

/** Joins the apps of which one was just built. The others are taken as their last build left them. */
export async function joinApps(
  root: string,
  services: FyrqoConfig['services'],
  built: readonly ResolvedConfig[],
): Promise<void> {
  const configs = new Map(
    built.flatMap((config) => (config.service ? [[config.service.name, config]] : [])),
  )
  const siteOf = async (name: string) =>
    builtSite(name, configs.get(name) ?? (await loadConfig(root, 'production', {}, name)))
  for (const [into, names] of appsInto(services)) {
    if (![into, ...names].some((name) => configs.has(name))) continue
    const site = await siteOf(into)
    const apps: BuiltSite[] = []
    const missing: string[] = []
    for (const name of names) {
      const app = await siteOf(name)
      if (app) apps.push(app)
      else missing.push(name)
    }
    if (site) joinSites(site, apps, (message) => console.log(`  ${message}`))
    else missing.unshift(into)
    if (missing.length)
      console.warn(
        `  [fyrqo] ${names.join(', ')} → ${into}: ${missing.join(', ')} has no build yet. \`fyrqo build ${[into, ...names].join(' ')}\` makes the whole address.`,
      )
  }
}
