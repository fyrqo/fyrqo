/** What only Bun has, in the server code for another host. `fyrqo dev` and the build run on Bun, so it works there. */
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { BuildMetafile, BunPlugin } from 'bun'
import { parseSync } from 'oxc-parser'
import { BUN_MODULE, EDGE_NAMES } from '#adapters/utils/host'
import { usedNames } from '#compiler'
import { anyNode } from '#compiler/ast'
import { within } from '#config/fs'
import { display, importReaches, importsOf, type ServerOnlyReach } from './boundary.ts'

/** The hosts without Bun, by adapter, as messages name them. A static export has no server: the build makes it. */
const HOSTS: Record<string, string> = {
  'fyrqo/adapters/aws-lambda': 'AWS Lambda',
  'fyrqo/adapters/cloudflare': EDGE_NAMES.cloudflare,
  'fyrqo/adapters/deno': 'Deno',
  'fyrqo/adapters/netlify': 'Netlify',
  'fyrqo/adapters/node': 'Node',
  'fyrqo/adapters/vercel': EDGE_NAMES.vercel,
}

/** The host an adapter builds for, when it is one without Bun. */
export const hostWithoutBun = (adapter: { name: string } | undefined): string | undefined =>
  HOSTS[adapter?.name ?? '']

/** Bun's modules stay imports of the server bundle, so that `checkBunCode` can name the files that have them. */
export const bunModules: BunPlugin = {
  name: 'fyrqo:bun-modules',
  setup(build) {
    build.onResolve({ filter: BUN_MODULE }, ({ path }) => ({ path, external: true }))
  },
}

type Import = BuildMetafile['inputs'][string]['imports'][number]

/** The metafile with only those imports of Bun's modules that `keep` takes. */
function keeping(
  metafile: BuildMetafile,
  keep: (imp: Import, importer: string) => boolean,
): BuildMetafile {
  const inputs = Object.entries(metafile.inputs).map(([key, input]) => [
    key,
    { ...input, imports: input.imports.filter((i) => !BUN_MODULE.test(i.path) || keep(i, key)) },
  ])
  return { ...metafile, inputs: Object.fromEntries(inputs) }
}

const ways = (found: readonly ServerOnlyReach[], end = ''): string[] =>
  found.map((f) => `    ${f.chain.join(' → ')}${end}`)

/** The source of a module. One that the build makes (a picture, `cloudflare:workers`) has no file. */
const sourceOf = (file: string): string => (existsSync(file) ? readFileSync(file, 'utf8') : '')

/** A page that is rendered while the app is built, by Bun. */
const PRERENDERED = /^export\s+const\s+prerender\b[^=]*=(?!\s*(?:false|null)\b)/m
const REVALIDATED = /^export\s+const\s+revalidate\b/m

/** Whether the server renders a route too: a page with `[slug]` for the addresses that the build did not name. */
function rendered(file: string, root: string): boolean {
  const source = sourceOf(file)
  return !PRERENDERED.test(source) || REVALIDATED.test(source) || display(root, file).includes('[')
}

/** How a module asks whether it runs on Bun. One that does has something for the other hosts. */
const ASKS =
  /\btypeof\s+Bun\b|\bglobalThis\s*\??\.\s*Bun\b|(['"`])Bun\1\s+in\s+globalThis\b|\bversions\s*\??\.\s*bun\b|\bisBun\b/

/** Whether a module uses the global `Bun` and never asks whether it is there. */
function usesBun(file: string): boolean {
  const source = sourceOf(file)
  if (!/\bBun\b/.test(source) || ASKS.test(source)) return false
  return usedNames(anyNode(parseSync(file, source).program)).has('Bun')
}

/**
 * Checks the server bundle (`code`) of an app for a host without Bun. Returns the error for an import that stops the
 * server as it starts. Warns about the app's own code that fails when it runs.
 */
export function checkBunCode(
  { metafile, code }: { metafile: BuildMetafile; code: string },
  entry: string,
  root: string,
  host: string,
): string | undefined {
  const entries = importsOf(metafile, entry)
  // The bundler puts every `import` at the top of the file, also that of a module which is loaded with `import()`.
  const stops = new Set(
    new Bun.Transpiler({ loader: 'js' })
      .scanImports(code)
      .flatMap((i) => (i.kind === 'import-statement' && BUN_MODULE.test(i.path) ? [i.path] : [])),
  )
  if (stops.size > 0) {
    const found = importReaches(
      keeping(metafile, (i) => i.kind === 'import-statement' && stops.has(i.path)),
      entries,
      { root, why: () => undefined, builtIn: () => '' },
    )
    const names = [...stops].join(', ')
    return `✖ ${host} does not have ${names}, but the server code imports it:
${ways(found).join('\n')}
  \`fyrqo dev\` and the build run on Bun, the finished server does not. Use a module that ${host} has, or \`bunAdapter()\`. A page rendered at build time can load it where it uses it: \`await import('${[...stops][0]}')\`.`
  }
  const own = (file: string): boolean => within(root, file) && !file.includes('node_modules')
  const live = entries.filter((file) => rendered(file, root))
  const later = [
    ...ways(
      importReaches(metafile, live, {
        root,
        why: (file) => (own(file) && usesBun(file) ? '' : undefined),
      }),
      ' → Bun',
    ),
    // A package that loads one looks first where it runs.
    ...ways(
      importReaches(
        keeping(metafile, (_, importer) => {
          const file = resolve(importer)
          return own(file) && !ASKS.test(sourceOf(file))
        }),
        live,
        { root, why: () => undefined, builtIn: (name) => (BUN_MODULE.test(name) ? '' : undefined) },
      ),
    ),
  ]
  if (later.length > 0)
    console.warn(
      `  [fyrqo] \`fyrqo dev\` and the build run on Bun, ${host} does not. This code fails there when it runs:\n${later.join('\n')}`,
    )
  return undefined
}
