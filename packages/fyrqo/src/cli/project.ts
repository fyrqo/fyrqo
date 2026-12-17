import { existsSync, lstatSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { loadConfig } from './config.ts'

/** The starter travels with the release. In the workspace, run the source directly. */
export async function projectCommand(command: string, args: string[], root: string): Promise<void> {
  const rest: string[] = []
  let service: string | undefined
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--root') {
      const value = args[++i]
      if (!value || value.startsWith('-')) throw new Error('--root needs a directory')
    } else if (arg === '--service' && command !== 'init') {
      const value = args[++i]
      if (service || !value || value.startsWith('-')) throw new Error('--service needs one name')
      service = value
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
  if (!kind || !path || extra.length || !Object.hasOwn(routes, kind))
    throw new Error(
      'Usage: fyrqo generate page|layout|server|error|404 <route> [--service name] [--dry-run]',
    )
  console.log(await generateRoute(root, kind, path, rest.includes('--dry-run'), service))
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
): Promise<string> {
  if (!Object.hasOwn(routes, kind) || !path) throw new Error('Invalid route')
  const config = await projectTarget(root, service)
  const route = routes[kind]
  if (!route) throw new Error('Unknown route kind')
  const parts = path === '/' ? [] : path.replace(/^\//, '').split('/')
  if (parts.some((part) => !/^[-a-zA-Z0-9_.()[\]]+$/.test(part) || part === '.' || part === '..'))
    throw new Error(`Invalid route path: ${path}`)
  const file = join(config.routesDir, ...parts, route.file)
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
  if (!dryRun) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, route.source, { flag: 'wx' })
  }
  return name
}

const routes: Record<string, { file: string; source: string }> = {
  page: {
    file: '+page.tsx',
    source: 'export default function Page() {\n  return <h1>New page</h1>\n}\n',
  },
  layout: {
    file: '+layout.tsx',
    source:
      "import type { ParentProps } from 'fyrqo'\n\nexport default function Layout(props: ParentProps) {\n  return <>{props.children}</>\n}\n",
  },
  server: {
    file: '+server.ts',
    source:
      "import { json } from 'fyrqo/server'\n\nexport function GET() {\n  return json({ ok: true })\n}\n",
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
