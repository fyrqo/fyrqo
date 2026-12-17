import { existsSync, lstatSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { ENDPOINT_METHODS } from '#router/rules'
import { loadConfig, type ResolvedConfig } from './config.ts'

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
    const pkg = join(import.meta.dir, '../..')
    const starter =
      existsSync(join(pkg, '../../scripts/build-types.ts')) &&
      existsSync(join(pkg, '../create-fyrqo/src/init.ts'))
        ? join(pkg, '../create-fyrqo')
        : join(pkg, 'dist/starter')
    const proc = Bun.spawn([process.execPath, join(starter, 'src/init.ts'), root, ...rest], {
      stdio: ['inherit', 'inherit', 'inherit'],
    })
    process.exitCode = await proc.exited
    return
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
  const files = planFiles(config, kind, path, methods)
  const names = files.map(({ file }) => checkPath(root, file))
  if (!dryRun) {
    const written: string[] = []
    try {
      for (const { file, source } of files) {
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, source, { flag: 'wx' })
        written.push(file)
      }
    } catch (error) {
      for (const file of written) unlinkSync(file)
      throw error
    }
  }
  return names.join('\n')
}

function checkPath(root: string, file: string): string {
  const name = relative(root, file)
  if (isAbsolute(name) || name.startsWith(`..${sep}`))
    throw new Error('Route must be inside the project')
  let dir = root
  for (const part of name.split(sep)) {
    dir = join(dir, part)
    const stat = lstatSync(dir, { throwIfNoEntry: false })
    if (stat?.isSymbolicLink() || (stat && dir === file))
      throw new Error(`Refusing to overwrite ${dir}`)
  }
  return name
}

const routes: Record<string, { file: string; source: string }> = {
  page: {
    file: '+page.tsx',
    source:
      "export const head = { title: 'New page' }\n\nexport default function Page() {\n  return <h1>New page</h1>\n}\n",
  },
  layout: {
    file: '+layout.tsx',
    source:
      "import type { ParentProps } from 'fyrqo'\n\nexport default function Layout(props: ParentProps) {\n  return <>{props.children}</>\n}\n",
  },
  error: {
    file: '+error.tsx',
    source: 'export default function ErrorPage() {\n  return <h1>Something went wrong</h1>\n}\n',
  },
  '404': {
    file: '+404.tsx',
    source: 'export default function NotFound() {\n  return <h1>Page not found</h1>\n}\n',
  },
}

/** Shared by the CLI and the project tool schema. */
export const generatorKinds = [
  ...Object.keys(routes),
  'server',
  'route',
  'contract',
  'island',
  'store',
  'channel',
]

function named(config: ResolvedConfig, kind: string, name: string) {
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) throw new Error('Use a single identifier for the name')
  if (kind === 'channel')
    return {
      file: join(config.channelsDir, `${name}.ts`),
      source: `import { s } from 'fyrqo/openapi'
import { channel, type Conn } from 'fyrqo/realtime'

export const contract = channel({
  client: { send: s.string().min(1).max(500) },
  server: { message: s.string() },
})

export function send(conn: Conn, message: string) {
  conn.emit('message', message)
}
`,
    }
  if (kind === 'store')
    return {
      file: join(config.srcDir, 'stores', `${name}.ts`),
      source: `import { signal } from 'fyrqo'
import { defineStore } from 'fyrqo/store'

export const ${name}Store = defineStore('${name}', () => {
  const count = signal(0)
  return { count }
})
`,
    }
  const component = name.charAt(0).toUpperCase() + name.slice(1)
  return {
    file: join(config.srcDir, 'components', `${component}.tsx`),
    source: `import { signal } from 'fyrqo'

export function ${component}() {
  const count = signal(0)
  return <button type="button" onClick={() => count.value++}>Count: {count.value}</button>
}
`,
  }
}

function planFiles(config: ResolvedConfig, kind: string, path: string, methods?: string) {
  if (['island', 'store', 'channel'].includes(kind)) return [named(config, kind, path)]
  const parts = path === '/' ? [] : path.replace(/^\//, '').split('/')
  if (parts.some((part) => !/^[-a-zA-Z0-9_.()[\]]+$/.test(part) || part === '.' || part === '..'))
    throw new Error(`Invalid route path: ${path}`)
  const dir = join(config.routesDir, ...parts)
  const route = routes[kind]
  if (route) return [{ file: join(dir, route.file), source: route.source }]
  const verbs = (methods ?? 'GET').split(',').map((m) => m.trim().toUpperCase())
  if (
    new Set(verbs).size !== verbs.length ||
    verbs.some((v) => !ENDPOINT_METHODS.some((m) => m === v))
  )
    throw new Error(`Choose distinct methods from ${ENDPOINT_METHODS.join(', ')}`)
  const file = join(dir, '+server.ts')
  const contracts = join(config.srcDir, 'contracts')
  const id = `/${parts.join('/')}`
  const json = "import { json } from 'fyrqo/server'\n"
  if (kind === 'server' || (kind === 'route' && !existsSync(contracts))) {
    return [
      {
        file,
        source:
          json +
          verbs.map((v) => `\nexport function ${v}() {\n  return json({ ok: true })\n}\n`).join(''),
      },
    ]
  }
  if (verbs.includes('OPTIONS')) throw new Error('Use server for OPTIONS without a contract')
  const contract = {
    file: join(contracts, ...parts, 'contract.ts'),
    source: `import { contract, s } from 'fyrqo/openapi'\n${verbs
      .map(
        (v) => `
export const ${v}Contract = contract({
  method: '${v}',
  path: '${id}',
  responses: { 200: s.object({ ok: s.boolean() }) },
})
`,
      )
      .join('')}`,
  }
  if (kind === 'contract') return [contract]
  const specifier = relative(dir, contract.file).split(sep).join('/')
  const imports = verbs.map((v) => `${v}Contract`).join(', ')
  const source = `import { implement } from 'fyrqo/openapi'
${json}import { ${imports} } from ${JSON.stringify(specifier.startsWith('../') ? specifier : `./${specifier}`)}
${verbs.map((v) => `\nexport const ${v} = implement(${v}Contract, async () => json({ ok: true }))\n`).join('')}`
  const test = {
    file: join(dir, 'server.test.ts'),
    source: `import { expect, test } from 'bun:test'
import { createContext } from 'fyrqo/test'
import { ${verbs.join(', ')} } from './+server.ts'
${verbs
  .map(
    (v) => `
test('${v} ${id}', async () => {
  const response = await ${v}(createContext({ method: '${v}' }))
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ ok: true })
})
`,
  )
  .join('')}`,
  }
  return [contract, { file, source }, test]
}
