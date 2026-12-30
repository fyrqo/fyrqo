/**
 * `dist/server/beside.js`: the code of an app that stays JavaScript beside its Rust server (RFC 0046 §4). The compiler
 * says what stays, and gives each module of the app as it is there. This bundles them for Bun, which the server starts.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { BunPlugin } from 'bun'
import { builtInEnv, OUTBOUND_IMPORT, OUTBOUND_MODULE, readsGlobalFetch } from '#compiler'
import { BESIDE_FILE, PortableError, ROUTES, type RustApp, UNITS } from '#compiler/rust'
import { bindingsEntry } from './bindings.ts'
import { bundledFiles, fail, frameworkResolver } from './build.ts'
import type { ResolvedConfig } from './config.ts'
import { DuoFiles } from './duo.ts'
import type { ServerProgram } from './languages/build.ts'
import { isNative } from './runtimes.ts'
import { bundleServerPackages, packageNotes } from './server-packages.ts'

type Staying = NonNullable<RustApp['staying']>

/** Where no Bun can run next to the program, as the message that stops the build names it. */
const ALONE: ReadonlyMap<string, string> = new Map([
  ['fyrqo/adapters/cloudflare', 'a Cloudflare Worker'],
  ['fyrqo/tauri', 'a desktop or mobile app'],
])

/** Why this build has no place for JavaScript beside its program, or `undefined` where it has one. */
function alone(config: ResolvedConfig): string | undefined {
  if (config.backend.javascript === 'refuse')
    return "`backend.javascript: 'refuse'` lets none run beside the program."
  const host = ALONE.get(config.adapter?.name ?? '')
  if (host) return `None can run beside the program in ${host}.`
  // The program and Bun talk over a Unix socket.
  return process.platform === 'win32' ? 'None can run beside the program on Windows.' : undefined
}

/**
 * Whether what Rust refuses stays JavaScript in this build. `portable: true` of an app that runs as TypeScript asks
 * whether all of it compiles, so there nothing stays.
 */
export const staysBeside = (config: ResolvedConfig): boolean =>
  isNative(config.backend.runtime) && alone(config) === undefined

/** `compile`, whose refusals say why the code can't stay JavaScript here. */
export async function orAlone(
  config: ResolvedConfig,
  compile: () => Promise<RustApp>,
): Promise<RustApp> {
  try {
    return await compile()
  } catch (error) {
    const why = isNative(config.backend.runtime) ? alone(config) : undefined
    if (!why || !(error instanceof PortableError) || error.rule.mistake) throw error
    throw error.and(`It can't stay JavaScript either: ${why}`)
  }
}

/** One line for each piece of code that stays JavaScript. */
export function besideNotes(root: string, staying: Staying | undefined): string[] {
  if (!staying) return []
  const lines = [...staying.units].flatMap(([file, units]) =>
    units.map((u) => `  ${relative(root, file)}:${u.line} ${u.label}: ${firstSentence(u.reason)}`),
  )
  const n = lines.length
  return [
    `${n === 1 ? '1 piece' : `${n} pieces`} of code can't be compiled and ${n === 1 ? 'stays' : 'stay'} JavaScript, which Bun runs beside the server:`,
    ...lines,
  ]
}

const firstSentence = (text: string): string =>
  /^.*?[.:](?=\s|$)/s.exec(text)?.[0].replace(/:$/, '.') ?? text

/** The modules of the app, as the compiler gives them. */
const appModules = ({ sources }: Staying): BunPlugin => ({
  name: 'fyrqo:beside',
  setup(build) {
    build.onLoad({ filter: /\.tsx?$/ }, ({ path }) => {
      const source = sources.get(path)
      if (source === undefined) return undefined
      const contents = readsGlobalFetch(path, source) ? source + OUTBOUND_IMPORT : source
      return { contents, loader: path.endsWith('x') ? 'tsx' : 'ts' }
    })
  },
})

/** The module that Bun starts with: every piece of the app that stays, and what calls it. */
function entryOf(config: ResolvedConfig, dir: string, { units, load, sources }: Staying): string {
  const lines: string[] = []
  const pieces: string[] = []
  const routes: string[] = []
  for (const [i, file] of load.entries()) {
    const own = units.get(file) ?? []
    const names = [
      ...(own.some((u) => !u.route) ? [[UNITS, `u${i}`, pieces] as const] : []),
      ...(own.some((u) => u.route) ? [[ROUTES, `r${i}`, routes] as const] : []),
    ]
    const from = JSON.stringify(file)
    for (const [, as, list] of names) list.push(`...${as}`)
    const imported = names.map(([name, as]) => `${name} as ${as}`).join(', ')
    lines.push(imported ? `import { ${imported} } from ${from}` : `import ${from}`)
  }
  if (routes.length > 0) lines.unshift(`import '@fyrqo/serve/beside-first'`)
  lines.push(`import { serveBeside } from '@fyrqo/serve/beside'`)
  if (routes.length > 0) lines.push(`import { besideRoutes } from '@fyrqo/serve/beside-route'`)
  const limits = config.server.fetch
  // The app's `fetch` has the limits that it has in the program.
  if (limits && [...sources].some(([file, source]) => readsGlobalFetch(file, source)))
    lines.push(
      `import { configureFetch } from '${OUTBOUND_MODULE}'`,
      `configureFetch(${JSON.stringify(limits)})`,
    )
  const hasBound = routes.length > 0 && Object.keys(config.bindings).length > 0
  const bound = hasBound ? bindingsEntry(config.bindings, dir) : undefined
  lines.push(...(bound?.imports ?? []))
  const own = bound ? `, ${bound.object}` : ''
  const passed = routes.length > 0 ? `, besideRoutes({ ${routes.join(', ')} }${own})` : ''
  lines.push(`await serveBeside({ ${pieces.join(', ')} }${passed})`)
  return `${lines.join('\n')}\n`
}

/**
 * Writes `beside.js` next to the binary, or removes that of an earlier build. `program`: of another language, which the
 * server calls too. Returns the files that are in it, for the bill of materials.
 */
export async function buildBeside(
  config: ResolvedConfig,
  staying: Staying | undefined,
  log: (message: string) => void,
  program?: ServerProgram | undefined,
  dev = false,
): Promise<string[] | undefined> {
  const serverDir = join(config.outDir, 'server')
  const out = join(serverDir, BESIDE_FILE)
  rmSync(out, { force: true })
  if (!staying) return undefined
  const dir = join(config.workDir, 'generated')
  const entry = join(dir, 'beside-entry.js')
  mkdirSync(dir, { recursive: true })
  mkdirSync(serverDir, { recursive: true })
  writeFileSync(entry, entryOf(config, dir, staying))
  const { server, packages } = await bundleServerPackages(
    {
      entrypoints: [entry],
      outdir: serverDir,
      naming: BESIDE_FILE,
      target: 'bun',
      format: 'esm',
      minify: true,
      sourcemap: config.sourcemap === false ? 'none' : 'linked',
      metafile: true,
      define: builtInEnv(dev, config.service?.form?.name),
      plugins: [
        frameworkResolver(config.root),
        program?.plugin() ?? new DuoFiles(config).plugin({ kind: 'file' }),
        appModules(staying),
      ],
      throw: false,
    },
    // The packages are for Bun, whatever serves the app.
    {
      root: config.root,
      adapter: { name: config.adapter?.name ?? '', serverTarget: 'bun' },
      backend: { runtime: 'ts' },
    },
    { outDir: config.outDir },
  )
  if (!server.success)
    fail('The build of the JavaScript beside the server', server.logs, config.root)
  for (const note of packageNotes(packages)) log(note)
  const folders = (packages?.folders ?? []).map((of) => join(of, 'package.json'))
  return [...bundledFiles(server.metafile).filter((f) => !f.startsWith(dir)), ...folders]
}
