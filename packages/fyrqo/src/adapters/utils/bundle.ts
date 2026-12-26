import { copyFileSync, cpSync, existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { BuildConfig } from 'bun'
import { isRecord } from '#config/guards'
import { HOST_FEATURES } from '#serve/types'
import { type EdgeHost, hostBundle } from './host.ts'
import { finishMap, serverMap } from './source-map.ts'

/** What the languages of `cli/languages` put next to the server bundle: an addon, a program, WebAssembly. */
const OWN_FILES = /^fyrqo-(?!.*\.(?:js|json|map)$)/

/** What a server bundle runs on. */
type Target = 'node' | 'browser' | 'bun' | EdgeHost

/** The native files a server bundle loads from its own folder: a Worker has only those of Fyrqo. */
function nativeFiles(dir: string, target: Target): string[] {
  const wanted = target === 'node' || target === 'bun' ? /\.(?:node|wasm)$/ : OWN_FILES
  return readdirSync(dir).filter((file) => wanted.test(file) || OWN_FILES.test(file))
}

/**
 * Fold host feature branches at the final bundle, after stage settings are known. Keep the code
 * for every stage the server might run, and for hand-written entries with no serve.json.
 */
function hostDefines(serverEntry: string): Record<string, string> {
  const file = join(dirname(serverEntry), 'serve.json')
  if (!existsSync(file)) return {}
  const serve: unknown = JSON.parse(readFileSync(file, 'utf8'))
  if (!isRecord(serve)) return {}
  const flags: Record<string, string> = {}
  for (const name of HOST_FEATURES) {
    const flag = name.charAt(0).toUpperCase() + name.slice(1)
    flags[`import.meta.fyrqoHost${flag}`] = String(Boolean(serve[name]))
  }
  return flags
}

/** The packages in a `node_modules` folder, by name. */
function packageNames(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir).flatMap((name) =>
    name.startsWith('@') ? readdirSync(join(dir, name)).map((own) => `${name}/${own}`) : [name],
  )
}

/** Bundles the file that runs. `mapBeside`: where its source map goes, see `finishMap`. */
export async function bundleServer(
  ctx: { outDir: string; serverEntry: string },
  code: string,
  outdir: string,
  naming: string,
  target: Target,
  external: string[] = [],
  mapBeside = false,
): Promise<void> {
  const entry = join(ctx.outDir, `.adapter-entry-${naming.replace(/\W/g, '_')}.js`)
  // What the build left out of the server bundle (`cli/server-packages.ts`) stays an import here too.
  const packages = join(ctx.outDir, 'node_modules')
  const names = packageNames(packages)
  const map = serverMap(ctx.serverEntry)
  await Bun.write(entry, code.replaceAll('__SERVER_ENTRY__', JSON.stringify(ctx.serverEntry)))
  try {
    const build: BuildConfig = {
      entrypoints: [entry],
      outdir,
      naming,
      format: 'esm',
      minify: true,
      define: {
        ...hostDefines(ctx.serverEntry),
        // See `data/drivers.ts`. Always with a value: a host that runs the file as a script knows no `import.meta`.
        'import.meta.fyrqoHostSqlite': String(target !== 'cloudflare'),
      },
      ...(map ? { sourcemap: mapBeside ? 'linked' : 'external' } : {}),
      // `rust:` imports: the Wasm module / Node-API addon stays a file next to the bundle. `import('bun')`: code that
      // never runs on Node. The build warned about it.
      external: ['*.wasm', '*.node', ...names, ...external, ...(target === 'node' ? ['bun'] : [])],
    }
    // Throws (with the build logs) when bundling fails.
    if (target === 'cloudflare' || target === 'vercel') await hostBundle(target, build)
    else await Bun.build({ ...build, target })
    if (map) finishMap(ctx.outDir, join(outdir, naming), map, mapBeside)
    for (const name of names) {
      // One that is there stays: `outdir` can be a folder with installed packages.
      const to = join(outdir, 'node_modules', name)
      if (!existsSync(to))
        cpSync(join(packages, name), to, { recursive: true, verbatimSymlinks: true })
    }
    const from = dirname(ctx.serverEntry)
    for (const file of nativeFiles(from, target)) copyFileSync(join(from, file), join(outdir, file))
  } finally {
    await Bun.file(entry).delete()
  }
}
