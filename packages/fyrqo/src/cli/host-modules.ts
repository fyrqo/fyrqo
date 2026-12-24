/** Modules that only the host of an app has: what the build does with them, which runs the app's bundle in Bun. */
import { readFileSync } from 'node:fs'
import type { BuildMetafile, BuildOutput, BunPlugin } from 'bun'
import { EDGE_CONDITIONS, edgeHost, edgeLacks, hostModules, leftToHost } from '#adapters/utils/host'
import { importReaches, importsOf } from './boundary.ts'
import { bunModules, checkBunCode, hostWithoutBun } from './bun-code.ts'
import type { ResolvedConfig } from './config.ts'

const CLOUDFLARE = 'cloudflare-module'

/**
 * `cloudflare:*` imports of the app and its packages (a database driver's `cloudflare:sockets`) are imported whole:
 * in Bun these modules are empty (`runCloudflareModules`), and a name they lack must not stop the bundle.
 */
const cloudflareModules: BunPlugin = {
  name: 'fyrqo:cloudflare-modules',
  setup(build) {
    build.onResolve({ filter: /^cloudflare:/ }, ({ path, importer }) =>
      importer.startsWith('whole:')
        ? { path, external: true }
        : { path: `whole:${path}`, namespace: CLOUDFLARE },
    )
    build.onLoad({ filter: /.*/, namespace: CLOUDFLARE }, ({ path }) => ({
      contents: `import * as own from ${JSON.stringify(path.slice('whole:'.length))}\nmodule.exports = own`,
      loader: 'js',
    }))
  },
}

let ready = false

/** For the commands that run a Worker's code in Bun: Cloudflare's own modules exist there, empty. */
export function runCloudflareModules(config: Pick<ResolvedConfig, 'adapter'>): void {
  if (ready || edgeHost(config.adapter) !== 'cloudflare') return
  ready = true
  Bun.plugin({
    name: 'fyrqo:cloudflare-modules',
    setup(build) {
      build.onLoad({ filter: /.*/, namespace: 'cloudflare' }, () => ({
        exports: { env: {} },
        loader: 'object',
      }))
    },
  })
}

/**
 * The Node modules a server bundle for Vercel imports that the Edge runtime does not have, with the ways to them.
 * `certain`: only what is imported as the bundle loads. Code behind `require` and `import()` may never run.
 */
function missing(metafile: BuildMetafile, entry: string, root: string, certain: boolean) {
  const inputs = Object.fromEntries(
    Object.entries(metafile.inputs).map(([key, input]) => [
      key,
      {
        ...input,
        imports: input.imports.flatMap((imp) => {
          if (certain && imp.kind !== 'import-statement') return []
          const name = leftToHost(imp)
          if (name === undefined) return [imp]
          return edgeLacks(name) ? [{ kind: imp.kind, path: `node:${name}`, external: true }] : []
        }),
      },
    ]),
  )
  const found = importReaches({ ...metafile, inputs }, importsOf(metafile, entry), {
    root,
    why: () => undefined,
    builtIn: (name) => (name.startsWith('node:') ? '' : undefined),
  })
  if (found.length === 0) return undefined
  return {
    names: found.map((f) => f.target).join(', '),
    ways: found.map((f) => `    ${f.chain.join(' → ')}`).join('\n'),
  }
}

/**
 * Checks the server bundle of an app for Vercel. Returns the error for Node modules the Edge runtime does not have.
 * Warns about the ones that fail only when they are used.
 */
function checkEdgeModules(
  metafile: BuildMetafile,
  entry: string,
  root: string,
): string | undefined {
  const stop = missing(metafile, entry, root, true)
  if (stop)
    return `✖ Vercel's Edge runtime does not have ${stop.names}, but the server code imports it:
${stop.ways}
  Use a Web API (\`crypto.subtle\`, \`fetch\`, \`ReadableStream\`) or a package made for the edge. A page rendered at build time can load the module where it uses it: \`await import('node:fs/promises')\`.`
  const later = missing(metafile, entry, root, false)
  if (later)
    console.warn(
      `  [fyrqo] Vercel's Edge runtime does not have ${later.names}. Code that uses it fails there:\n${later.ways}`,
    )
  return undefined
}

/** How the server code of an app is bundled. */
export interface ServerHost {
  target: 'browser' | 'bun' | 'node'
  conditions?: string[]
  plugins: BunPlugin[]
  /** What stops the build, from the finished bundle. */
  check(server: BuildOutput, entry: string): string | undefined
}

/** A build is for the adapter's host. `local`: the dev server and the test kit run the app themselves, in Bun. */
export function serverHost(
  config: Pick<ResolvedConfig, 'adapter' | 'root'>,
  local: boolean,
): ServerHost {
  const edge = edgeHost(config.adapter)
  runCloudflareModules(config)
  const other = local ? undefined : hostWithoutBun(config.adapter)
  const plugins = [
    ...(edge === 'cloudflare' ? [cloudflareModules] : []),
    ...(other ? [bunModules] : []),
  ]
  const check: ServerHost['check'] = ({ metafile, outputs }, entry) => {
    const file = outputs.find((o) => o.kind === 'entry-point')?.path
    if (!other || !metafile || !file) return undefined
    return (
      checkBunCode({ metafile, code: readFileSync(file, 'utf8') }, entry, config.root, other) ??
      (edge === 'vercel' ? checkEdgeModules(metafile, entry, config.root) : undefined)
    )
  }
  if (!edge || local)
    return {
      target: (edge ? undefined : config.adapter?.serverTarget) ?? 'node',
      plugins,
      check,
    }
  return {
    target: 'browser',
    conditions: EDGE_CONDITIONS[edge],
    plugins: [...plugins, hostModules(edge)],
    check,
  }
}
