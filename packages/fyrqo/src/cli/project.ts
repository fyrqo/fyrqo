import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { CONTRACTS_DIR, SRC_DIR } from '#config/defaults'
import { ENDPOINT_METHODS } from '#router/rules'
import { endpointPattern, importPath } from '#router/scan'
import { loadConfig, type ResolvedConfig } from './config.ts'
import { type ProjectFile, writePlan } from './project-files.ts'
import { findingText, projectNeeds } from './project-needs.ts'
import { starterDir, starterParts } from './starter.ts'
import { contractMember } from './workspace.ts'

/** The starter travels with the release. In the workspace, run the source directly. */
export async function projectCommand(command: string, args: string[], root: string): Promise<void> {
  const rest: string[] = []
  let service: string | undefined
  let methods: string | undefined
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--root') {
      const value = args[++i]
      if (!value || value.startsWith('-')) throw new Error('--root needs a directory')
    } else if (arg === '--service' && command !== 'init') {
      const value = args[++i]
      if (service || !value || value.startsWith('-')) throw new Error('--service needs one name')
      service = value
    } else if (arg === '--methods' && command !== 'init') {
      const value = args[++i]
      if (methods || !value || value.startsWith('-')) throw new Error('--methods needs one list')
      methods = value
    } else if (arg) rest.push(arg)
  }
  if (command === 'init') {
    const starter = starterDir()
    const proc = Bun.spawn([process.execPath, join(starter, 'src/init.ts'), root, ...rest], {
      stdio: ['inherit', 'inherit', 'inherit'],
    })
    process.exitCode = await proc.exited
    // It keeps the files that are there, and those can be another tool's.
    const needs = process.exitCode ? [] : projectNeeds(root)
    if (needs.length)
      console.log(`\nYour own files still need this:\n${needs.map(findingText).join('\n')}`)
    return
  }
  if (command === 'add') {
    if (methods) throw new Error('Use --methods with generate route')
    const { addProject } = await import('./project-add.ts')
    return addProject(
      root,
      rest.filter((a) => a !== '--dry-run' && a !== '--no-install'),
      rest.includes('--dry-run'),
      !rest.includes('--no-install'),
      service,
    )
  }
  const [kind, path, ...extra] = rest.filter((a) => a !== '--dry-run')
  if (!kind || !path || extra.length || !generatorKinds.includes(kind))
    throw new Error(
      `Usage: fyrqo generate ${generatorKinds.join('|')} <path> [--methods GET,PATCH] [--service name] [--dry-run]`,
    )
  console.log(await generateRoute(root, kind, path, rest.includes('--dry-run'), service, methods))
}

/** Never let a tool silently fall back to an unused root directory in a service project. */
export async function projectTarget(root: string, service?: string) {
  const config = await loadConfig(root, 'dev', {}, service)
  if (!config.service && Object.keys(config.services).length) {
    throw new Error('Choose a service with --service <name>')
  }
  return config
}

/** Generate one new route inside the configured directory, refusing existing paths. */
export async function generateRoute(
  root: string,
  kind: string,
  path: string,
  dryRun: boolean,
  service?: string,
  methods?: string,
): Promise<string> {
  if (!generatorKinds.includes(kind) || !path) throw new Error('Invalid route')
  const config = await projectTarget(root, service)
  if (methods !== undefined && !['server', 'route', 'contract'].includes(kind))
    throw new Error('--methods needs route, server or contract')
  return writePlan(root, await planFiles(config, kind, path, methods), dryRun)
}

const pages: Record<string, string> = {
  page: '+page.tsx',
  layout: '+layout.tsx',
  error: '+error.tsx',
  '404': '+404.tsx',
}

/** Shared by the CLI and the project tool schema. */
export const generatorKinds = [
  ...Object.keys(pages),
  'server',
  'route',
  'contract',
  'island',
  'store',
  'channel',
]

async function named(config: ResolvedConfig, kind: string, name: string) {
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) throw new Error('Use a single identifier for the name')
  const { render } = await starterParts()
  if (kind === 'channel')
    return { file: join(config.channelsDir, `${name}.ts`), source: render('generators/channel.ts') }
  if (kind === 'store')
    return {
      file: join(config.srcDir, 'stores', `${name}.ts`),
      source: render('generators/store.ts', { name }),
    }
  const component = name.charAt(0).toUpperCase() + name.slice(1)
  return {
    file: join(config.srcDir, 'components', `${component}.tsx`),
    source: render('generators/island.tsx', { name: component }),
  }
}

function routeParts(path: string) {
  const parts = path === '/' ? [] : path.replace(/^\//, '').split('/')
  if (parts.some((part) => !/^[-a-zA-Z0-9_.()[\]]+$/.test(part) || part === '.' || part === '..'))
    throw new Error(`Invalid route path: ${path}`)
  return parts
}

export async function planFiles(
  config: ResolvedConfig,
  kind: string,
  path: string,
  methods?: string,
): Promise<ProjectFile[]> {
  if (['island', 'store', 'channel'].includes(kind)) return [await named(config, kind, path)]
  let parts = routeParts(path)
  const { render, endpoint } = await starterParts()
  const page = pages[kind]
  if (page)
    return [
      { file: join(config.routesDir, ...parts, page), source: render(`generators/${kind}.tsx`) },
    ]
  const verbs = (methods ?? 'GET').split(',').map((m) => m.trim().toUpperCase())
  if (
    new Set(verbs).size !== verbs.length ||
    verbs.some((v) => !ENDPOINT_METHODS.some((m) => m === v))
  )
    throw new Error(`Choose distinct methods from ${ENDPOINT_METHODS.join(', ')}`)
  const options = config.create
  const prefix = options?.apiDir
  if (kind !== 'server' && prefix && !('/' + parts.join('/') + '/').startsWith('/' + prefix + '/'))
    parts = [...prefix.split('/'), ...parts]
  const dir = join(config.routesDir, ...parts)
  const id = endpointPattern(parts.join('/'), config.api.base)
  const pkg = options?.contractsPackage
  const member = pkg && kind !== 'server' ? contractMember(config.root, pkg) : undefined
  const contracts = member
    ? join(member, SRC_DIR)
    : join(config.srcDir, options?.contractsDir ?? CONTRACTS_DIR)
  const local =
    options?.schema === 'none'
      ? 'none'
      : (options?.types ??
        (member || existsSync(contracts) ? 'contracts' : options?.schema ? 'routes' : 'none'))
  const types = kind === 'contract' ? 'contracts' : kind === 'server' ? 'none' : local
  if (verbs.includes('OPTIONS') && types === 'contracts')
    throw new Error('Use server for OPTIONS without a contract')
  const schema = options?.schema
  const file = join(contracts, ...parts, 'contract.ts')
  const plan = endpoint({
    id: JSON.stringify(id).slice(1, -1).replaceAll("'", "\\'"),
    methods: verbs,
    types,
    schema: types === 'none' ? 'none' : !schema || schema === 'none' ? 'fyrqo' : schema,
    specifier: member ? [pkg, ...parts, 'contract.ts'].join('/') : importPath(dir, file),
  })
  const files: ProjectFile[] = []
  if (plan.contract) files.push({ file, source: plan.contract, ...(member ? { member } : {}) })
  if (kind !== 'contract') {
    files.push({ file: join(dir, '+server.ts'), source: plan.handler })
    if (plan.test) files.push({ file: join(dir, 'server.test.ts'), source: plan.test })
  }
  return files
}
