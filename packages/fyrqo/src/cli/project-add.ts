import { existsSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { parseSync } from 'oxc-parser'
import {
  CHANNELS_DIR,
  HOOKS_FILE,
  JOBS_DIR,
  ROUTES_DIR,
  SERVER_PORT,
  SRC_DIR,
  STARTER_API_DIR,
} from '#config/defaults'
import { I18N_DIR } from '#config/defaults-i18n'
import { isRecord } from '#config/guards'
import { securityRule } from '#config/headers'
import { wranglerPlan } from './add.ts'
import { loadConfig, type ResolvedConfig } from './config.ts'
import { ConfigEdit } from './config-edit.ts'
import { ADAPTERS, EXTRAS } from './create-options.ts'
import { cssHeader } from './css-bundle.ts'
import { writtenName } from './forms.ts'
import { CONFIG_FILE } from './out-dir.ts'
import { planFiles, projectTarget } from './project.ts'
import { current, type ProjectFile, writePlan } from './project-files.ts'
import { starterParts } from './starter.ts'
import { allowedPolicies, policyNames } from './trusted-types.ts'

type Parts = Awaited<ReturnType<typeof starterParts>>
const slash = (base: string, path: string) => relative(base, path).split(sep).join('/')

function addService(config: ResolvedConfig, name: string, edit: ConfigEdit, parts: Parts) {
  if (
    !/^[A-Za-z0-9][\w-]*$/.test(name) ||
    /^\d+$/.test(name) ||
    Object.hasOwn(config.services, name)
  )
    throw new Error('Use a new, nonnumeric service name made of letters, digits, _ or -')
  const { root, srcDir } = config
  const files: ProjectFile[] = []
  const used = new Set(Object.values(config.services).map((s) => s.port))
  let port = config.server.port ?? SERVER_PORT
  function service(name: string, dir: string, options: string[]) {
    const file = join(dir, 'server.ts')
    files.push({ file, source: parts.render('services/entry.ts', { options: options.join(', ') }) })
    while (used.has(port) && port < 65536) port++
    if (port > 65535) throw new Error('Set a lower server port before adding services')
    used.add(port)
    edit.add(name, `{ entry: ${JSON.stringify(slash(root, file))}, port: ${port} }`, 'services')
  }
  if (!Object.keys(config.services).length) {
    // A start file resets the folder conventions. Carry all custom paths into the original service.
    const paths = [
      ['routes', config.routesDir, ROUTES_DIR],
      ['hooks', config.hooksFile, HOOKS_FILE],
      ['channels', config.channelsDir, CHANNELS_DIR],
      ['jobs', config.jobsDir, JOBS_DIR],
    ] as const
    const options = paths.flatMap(([key, path, defaultName]) => {
      const dir = slash(srcDir, path)
      const value = JSON.stringify(dir)
      return dir === defaultName
        ? []
        : [key + ': ' + (key === 'jobs' ? '{ dir: ' + value + ' }' : value)]
    })
    const first = name === 'main' ? 'app' : 'main'
    service(first, srcDir, options)
    const out = slash(root, config.outDir)
    edit.notes.push(
      `The app you had is the service "${first}" now. It builds into ${out}/${first} instead of ${out}: start it from there, or with fyrqo start ${first}`,
    )
  }
  const dir = join(root, 'services', name)
  service(name, dir, [])
  files.push({
    file: join(dir, ROUTES_DIR, 'status/+server.ts'),
    source: parts.render('services/status.ts'),
  })
  return files
}

/** Leave existing pins and package manager choices alone. */
function dependencies(
  root: string,
  group: string,
  wanted: Record<string, string>,
  changes: string[],
) {
  const file = join(root, 'package.json')
  const before = current(root, file)
  if (!before) throw new Error('Create package.json first')
  const pkg: unknown = JSON.parse(before)
  if (!isRecord(pkg)) throw new Error('Expected an object in package.json')
  const existing = pkg[group] ?? {}
  if (!isRecord(existing)) throw new Error('Expected an object in ' + group)
  let modified = false
  for (const [name, version] of Object.entries(wanted)) {
    if (
      [pkg.dependencies, pkg.devDependencies].some(
        (map) => isRecord(map) && Object.hasOwn(map, name),
      )
    )
      continue
    existing[name] = version
    changes.push(group + '.' + name + ' ' + version)
    modified = true
  }
  if (!modified) return []
  pkg[group] = existing
  const indent = /\n([ \t]+)"/.exec(before)?.[1] ?? (before.includes('\n') ? '  ' : '')
  const source = (
    JSON.stringify(pkg, null, indent) + (before.endsWith('\n') ? '\n' : '')
  ).replaceAll('\n', before.includes('\r\n') ? '\r\n' : '\n')
  return [{ file, before, source }]
}

function themeSheet(spec: string) {
  return (
    /^@prismora\/elements\/css(?:\/(?:theme|foundation(?:-core)?|core)\.css)?$/.test(spec) ||
    /(?:^|\/)prismora\.theme\.css$/.test(spec)
  )
}

function layoutTheme(config: ResolvedConfig) {
  return ['tsx', 'ts', 'jsx', 'js'].some((ext) => {
    const file = join(config.routesDir, '+layout.' + ext)
    const source = current(config.root, file)
    return (
      source &&
      parseSync(file, source).program.body.some(
        (stmt) =>
          stmt.type === 'ImportDeclaration' &&
          stmt.importKind !== 'type' &&
          themeSheet(stmt.source.value),
      )
    )
  })
}

/** The rules of a starter's stylesheet. Older starters have them outside a layer. */
const starterRules = (css: string): string =>
  css.replace(/^\/\*.*\*\/$|@layer base(?:;| \{)|[\s}]/gm, '')

function theme(config: ResolvedConfig, parts: Parts, changes: string[]) {
  const file = join(config.srcDir, 'app.css')
  const before = current(config.root, file)
  const files: ProjectFile[] = dependencies(
    config.root,
    'dependencies',
    parts.libraries.prismora,
    changes,
  )
  const sheet = parts.render('extras/prismora.css')
  const line = /^@import .*;$/m.exec(sheet)?.[0] ?? ''
  const provided = layoutTheme(config)
  const starter = parts.appStyles(true)
  const untouched = (own: string): boolean =>
    before !== undefined && starterRules(before) === starterRules(own)
  // Only untouched starter CSS can be migrated automatically. Preserve every authored rule.
  if (before !== undefined && [parts.appStyles(false), starter, sheet].some(untouched)) {
    const tokens = untouched(sheet) ? sheet : starter
    // What goes before the import, the order of the layers, is only for it.
    const source = provided ? tokens.slice(tokens.indexOf(line) + line.length).trimStart() : tokens
    if (before !== source) {
      changes.push('Use theme tokens in the starter stylesheet')
      files.push({ file, before, source })
    }
  } else if (!provided) {
    if (before === undefined) files.push({ file, source: sheet })
    else if (
      !cssHeader(before).rules.some((rule) => typeof rule !== 'string' && themeSheet(rule.spec))
    ) {
      const at = /^\uFEFF?(?:@charset\s+"[^"]+";\s*)?/.exec(before)?.[0].length ?? 0
      changes.push(line)
      files.push({
        file,
        before,
        source:
          before.slice(0, at) + line + (before.includes('\r\n') ? '\r\n' : '\n') + before.slice(at),
      })
    }
  }
  return files
}

/** Where the app's headers name the Trusted Types policies a page may make, the elements' own have to be there too. */
function allowPolicies(config: ResolvedConfig, edit: ConfigEdit, names: readonly string[]) {
  const allowed = allowedPolicies([securityRule(config.security, 'production', [])])
  const missing = names.filter((name) => allowed && !allowed.includes(name))
  if (!allowed || !missing.length) return []
  const all = [...allowed, ...missing]
  if (edit.allowPolicies(missing, all)) return []
  // A service with a start file can have its headers from the project's config.
  const file = join(config.root, CONFIG_FILE)
  const before = config.service?.entry ? current(config.root, file) : undefined
  const shared = new ConfigEdit(before ?? '')
  if (before && shared.allowPolicies(missing, all)) {
    edit.changes.push(...shared.changes)
    return [{ file, before, source: shared.text }]
  }
  console.warn(
    `[fyrqo] Your Content-Security-Policy does not allow the Trusted Types policies of these elements yet, and the browser would stop them. Set this list in the options of securityHeaders: csp: { 'trusted-types': [${policyNames(all)}] }`,
  )
  return []
}

function adapter(config: ResolvedConfig, name: string, edit: ConfigEdit, parts: Parts) {
  const host = ADAPTERS.find((id) => id === name)
  if (!host) throw new Error('Choose an adapter from ' + ADAPTERS.join(', '))
  const files: ProjectFile[] = []
  const specifier = 'fyrqo/adapters/' + host
  if (config.backend.runtime === 'rust' && !['rust', 'static', 'cloudflare'].includes(host))
    throw new Error(host + ' does not support the Rust runtime')
  if (host === 'rust' && config.backend.runtime !== 'rust') edit.add('runtime', "'rust'", 'backend')
  if (config.adapter?.name !== specifier) {
    const local = edit.use(parts.adapterName(host), specifier)
    edit.add('adapter', local + '()')
  }
  if (host === 'cloudflare') {
    if (config.service)
      throw new Error('Configure Cloudflare bindings per service in the start file')
    edit.changes.push(...wranglerPlan(config.root, files))
    files.push(...dependencies(config.root, 'devDependencies', parts.CLOUDFLARE_DEV, edit.changes))
  }
  return files
}

async function api(config: ResolvedConfig, contracts: boolean, edit: ConfigEdit) {
  const create = { ...config.create }
  if (create.apiDir === undefined) {
    create.apiDir = STARTER_API_DIR
    edit.choose('apiDir', create.apiDir)
  }
  if (contracts) {
    create.types = 'contracts'
    edit.choose('types', create.types)
    if (create.schema === 'none') {
      create.schema = 'fyrqo'
      edit.choose('schema', create.schema)
    }
  } else if (!create.types && !create.contractsPackage && create.schema !== 'none') {
    create.types = 'routes'
    edit.choose('types', create.types)
  }
  return planFiles({ ...config, create }, 'route', contracts ? '/status' : '/hello')
}

function extra(config: ResolvedConfig, feature: string, edit: ConfigEdit, parts: Parts) {
  const files: ProjectFile[] = []
  if (feature === 'prismora')
    return [
      ...allowPolicies(config, edit, parts.PRISMORA_POLICIES),
      ...theme(config, parts, edit.changes),
    ]
  const dir = join(config.srcDir, relative(SRC_DIR, I18N_DIR))
  const path = slash(config.root, dir)
  const setting = parts.extraOptions(feature, path === I18N_DIR ? undefined : path)
  if (feature === 'i18n' && !config.i18n && setting) {
    edit.add(setting.name, setting.value)
    files.push({ file: join(dir, 'es.po'), source: parts.render('extras/es.po') })
  }
  if (feature === 'pwa') {
    if (!config.icon && existsSync(join(config.root, parts.PWA_ICON))) {
      edit.add('icon', `'${parts.PWA_ICON}'`)
      files.push(...dependencies(config.root, 'devDependencies', parts.ICON_DEV, edit.changes))
    }
    if (!config.pwa && setting) edit.add(setting.name, setting.value)
  }
  for (const plugin of parts.pluginsFor(feature)) {
    if (
      (plugin === 'openapi' && config.api.document) ||
      (plugin === 'apiDocs' && config.api.docs) ||
      (plugin === 'sessions' && config.app.session)
    )
      continue
    edit.plugin(plugin)
    if (plugin === 'sessions')
      files.push({
        file: join(config.routesDir, 'private/+server.ts'),
        source: parts.render('extras/guard.ts'),
      })
  }
  return files
}

const named = ['service', 'adapter', 'channel', 'store']
const features = ['api', 'contracts', 'service', 'adapter', ...EXTRAS]

/** One feature per operation. Validate the whole plan before editing a project. */
export async function addProject(
  root: string,
  args: string[],
  dry: boolean,
  install: boolean,
  service?: string,
) {
  const [key, value, ...rest] = args
  if (
    !key ||
    !features.includes(key) ||
    rest.length ||
    named.includes(key) !== !!value ||
    value?.startsWith('-')
  )
    throw new Error(
      'Usage: fyrqo add <' +
        features.join('|') +
        '> [name] [--service name] [--dry-run] [--no-install]',
    )
  if (key === 'service' && service) throw new Error('Add a new service at the project root')
  const config =
    key === 'service' ? await loadConfig(root, 'dev') : await projectTarget(root, service)
  const host = config.adapter?.name.split('/').pop()
  if (
    host === 'static' &&
    ['api', 'contracts', 'channel', 'api-docs', 'sessions', 'service'].includes(key)
  )
    throw new Error('This feature needs a server adapter')
  if (key === 'channel' && host && ['vercel', 'netlify', 'aws-lambda'].includes(host))
    throw new Error('Choose an adapter that supports channels')
  const file = config.service?.entry ?? join(root, CONFIG_FILE)
  const before = current(root, file)
  const edit = new ConfigEdit(
    before ?? 'export default {}\n',
    config.service?.entry ? undefined : writtenName(config.service),
  )
  const parts = await starterParts()
  const name = value ?? ''
  let files: ProjectFile[]
  switch (key) {
    case 'channel':
    case 'store':
      files = await planFiles(config, key, name)
      break
    case 'api':
    case 'contracts':
      files = await api(config, key === 'contracts', edit)
      break
    case 'service':
      files = addService(config, name, edit, parts)
      break
    case 'adapter':
      files = adapter(config, name, edit, parts)
      break
    default:
      files = extra(config, key, edit, parts)
  }
  if (edit.text !== (before ?? 'export default {}\n'))
    files.push({ file, source: edit.text, ...(before !== undefined ? { before } : {}) })
  const output = writePlan(root, files, dry)
  console.log(
    [
      output || 'Already configured',
      ...edit.changes.map((line) => '+ ' + line),
      ...edit.notes,
    ].join('\n'),
  )
  if (!dry && files.some((entry) => entry.file === join(root, 'package.json'))) {
    if (!install) {
      console.log('Run bun install after reviewing the changes.')
      return
    }
    const proc = Bun.spawn([process.execPath, 'install'], {
      cwd: root,
      env: process.env,
      stdio: ['inherit', 'inherit', 'inherit'],
    })
    if ((await proc.exited) !== 0)
      throw new Error('Files written. Resolve the install error and rerun bun install.')
  }
}
