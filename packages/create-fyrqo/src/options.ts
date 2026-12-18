import { ADAPTERS, EXTRAS, SCHEMAS, STARTER_API_DIR, TYPE_SOURCES } from './versions.ts'

export const adapters = ADAPTERS
export const kinds = ['app-api', 'app', 'api', 'static'] as const
export const layouts = ['single', 'monorepo', 'services'] as const

export interface Options {
  name: string
  kind?: (typeof kinds)[number]
  layout?: (typeof layouts)[number]
  types?: (typeof TYPE_SOURCES)[number]
  schema?: (typeof SCHEMAS)[number]
  adapter: (typeof adapters)[number]
  backend: 'ts' | 'rust'
  routes?: { include?: string[]; exclude?: string[] }
  apiDir?: string
  extras?: (typeof EXTRAS)[number][]
  template?: string
}

export const hasApi = (kind: Options['kind']) => kind === 'api' || kind === 'app-api'

export function supports(kind: Options['kind'], host: Options['adapter'], extra: string) {
  if (['store', 'pwa', 'prismora', 'i18n'].includes(extra)) return kind !== 'api'
  if (extra === 'api-docs') return hasApi(kind)
  if (extra === 'channel') return ['bun', 'node', 'deno', 'rust', 'cloudflare'].includes(host)
  return host !== 'static'
}

export function hosts(kind: Options['kind'], backend: string) {
  return adapters.filter((host) => {
    if (kind === 'static') return host === 'static'
    if (host === 'static' && hasApi(kind)) return false
    return backend === 'rust' ? ['rust', 'cloudflare', 'static'].includes(host) : host !== 'rust'
  })
}

const paths = (value: string | undefined) =>
  value
    ?.split(',')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => (p.startsWith('/') ? p : `/${p}`))

export const flag = (args: string[], name: string) => {
  const index = args.indexOf('--' + name)
  return index < 0 ? undefined : args[index + 1]
}

export const valueFlags = [
  'adapter',
  'backend',
  'kind',
  'layout',
  'types',
  'schema',
  'api-dir',
  'include',
  'exclude',
  'with',
  'template',
  'preset',
]

/** Consume flag values by position. A folder can have the same name as a value. */
export function argumentsOf(args: string[]): { name?: string } | string {
  const result: { name?: string } = {}
  const seen = new Set<string>()
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (!arg?.trim() || arg.includes('\0')) return 'Empty or invalid project argument'
    if (!arg.startsWith('-')) {
      if (result.name) return 'Expected one project directory'
      result.name = arg
      continue
    }
    if (seen.has(arg)) return 'Repeated option: ' + arg
    seen.add(arg)
    if (['--yes', '--dry-run', '--no-install', '--no-git'].includes(arg)) continue
    if (!arg.startsWith('--') || !valueFlags.includes(arg.slice(2))) return 'Unknown option: ' + arg
    const value = args[++i]
    if (!value?.trim() || value.startsWith('-') || value.includes('\0'))
      return arg + ' needs a value'
    if ((arg === '--include' || arg === '--exclude') && !paths(value)?.length)
      return arg + ' needs a route'
  }
  return result
}

function choices(args: string[], adapter: Options['adapter'], kind: Options['kind']) {
  const layout = layouts.find((x) => x === flag(args, 'layout'))
  const schema = SCHEMAS.find((x) => x === flag(args, 'schema'))
  const types = TYPE_SOURCES.find((x) => x === flag(args, 'types'))
  if (!layout && flag(args, 'layout')) return '--layout must be ' + layouts.join(', ')
  if (!types && flag(args, 'types')) return '--types must be ' + TYPE_SOURCES.join(', ')
  if (!schema && flag(args, 'schema')) return '--schema must be ' + SCHEMAS.join(', ')
  const folder = flag(args, 'api-dir')
  if ((schema || types || folder) && !hasApi(kind))
    return '--schema, --types and --api-dir require --kind api or app-api'
  if (layout === 'services' && !hasApi(kind)) return 'The services example needs an API'
  if (types && schema && (types === 'none') !== (schema === 'none'))
    return '--types none and --schema none must agree'
  const apiDir = folder === 'none' ? '' : folder
  if (apiDir !== '' && apiDir?.split('/').some((s) => !/^[A-Za-z0-9_-]+$/.test(s)))
    return 'Use a relative folder for --api-dir, or none'
  const extraList =
    flag(args, 'with')
      ?.split(',')
      .map((s) => s.trim()) ?? []
  const extras = EXTRAS.filter((e) => extraList.includes(e))
  if (extras.length !== extraList.length)
    return '--with needs distinct choices from ' + EXTRAS.join(', ')
  const unsupported = extras.find((e) => !supports(kind, adapter, e))
  if (unsupported) return `${unsupported} is unavailable for ${kind} on ${adapter}`
  return {
    ...(layout ? { layout } : {}),
    ...(types ? { types } : {}),
    ...(schema ? { schema } : {}),
    ...(apiDir !== undefined ? { apiDir } : {}),
    ...(extras.length ? { extras } : {}),
  }
}

export function parseArgs(args: string[]): Options | string {
  const parsed = argumentsOf(args)
  if (typeof parsed === 'string') return parsed
  const name = parsed.name ?? 'fyrqo-app'
  const kind = kinds.find((k) => k === flag(args, 'kind'))
  if (flag(args, 'kind') && !kind) return '--kind must be ' + kinds.join(', ')
  const backend = flag(args, 'backend') ?? 'ts'
  if (backend !== 'ts' && backend !== 'rust') return '--backend must be "ts" or "rust"'
  const host =
    flag(args, 'adapter') ?? (kind === 'static' ? 'static' : backend === 'rust' ? 'rust' : 'bun')
  const adapter = adapters.find((a) => a === host)
  if (!adapter) return '--adapter must be ' + adapters.join(', ')
  if (kind === 'static' && adapter !== 'static') return '--kind static needs --adapter static'
  if (hasApi(kind) && adapter === 'static') return 'An API needs a server adapter'
  if (!hosts(kind, backend).includes(adapter))
    return backend === 'rust'
      ? 'Use --adapter rust, static or cloudflare with --backend rust'
      : 'The rust adapter needs --backend rust'
  const include = paths(flag(args, 'include'))
  const exclude = paths(flag(args, 'exclude'))
  const routes =
    include || exclude
      ? { ...(include ? { include } : {}), ...(exclude ? { exclude } : {}) }
      : undefined
  const extra = choices(args, adapter, kind ?? (host === 'static' ? 'static' : 'app-api'))
  if (typeof extra === 'string') return extra
  const template = flag(args, 'template')
  if (
    template &&
    valueFlags.some((key) => !['template', 'preset'].includes(key) && flag(args, key))
  )
    return '--template selects a complete project and cannot be combined with starter choices'
  return {
    name,
    adapter,
    backend,
    ...(kind ? { kind } : {}),
    ...(routes ? { routes } : {}),
    ...extra,
    ...(template ? { template } : {}),
  }
}

/** Resolve the implicit defaults once for all template parts. */
export function projectOptions(o: Options) {
  const kind = o.kind ?? (o.adapter === 'static' ? 'static' : 'app-api')
  const types = !hasApi(kind) || o.schema === 'none' ? 'none' : (o.types ?? TYPE_SOURCES[0])
  const schema = types === 'none' ? 'none' : (o.schema ?? SCHEMAS[0])
  return {
    ...o,
    kind,
    layout: o.layout ?? layouts[0],
    apiDir: o.apiDir ?? (o.layout === 'services' ? '' : STARTER_API_DIR),
    types,
    schema,
    extras: o.extras ?? [],
  }
}

export type Project = ReturnType<typeof projectOptions>
