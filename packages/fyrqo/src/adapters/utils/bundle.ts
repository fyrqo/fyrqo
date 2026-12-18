import { copyFileSync, existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isRecord } from '#config/guards'
import { HOST_FEATURES } from '#serve/types'

/** Files `rust:` imports load next to the server bundle (see `fyrqo/src/crates.ts`). */
const RUST_FILES = ['fyrqo-addon.wasm', 'fyrqo-addon.node']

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

export async function bundleServer(
  ctx: { outDir: string; serverEntry: string },
  code: string,
  outdir: string,
  naming: string,
  target: 'node' | 'browser' | 'bun',
  external: string[] = [],
): Promise<void> {
  const entry = join(ctx.outDir, `.adapter-entry-${naming.replace(/\W/g, '_')}.js`)
  await Bun.write(entry, code.replaceAll('__SERVER_ENTRY__', JSON.stringify(ctx.serverEntry)))
  try {
    // Throws (with the build logs) when bundling fails.
    await Bun.build({
      entrypoints: [entry],
      outdir,
      naming,
      target,
      format: 'esm',
      minify: true,
      define: hostDefines(ctx.serverEntry),
      // `rust:` imports: the Wasm module / Node-API addon stays a file next to the bundle.
      external: ['*.wasm', '*.node', ...external],
    })
    for (const f of RUST_FILES) {
      const from = join(dirname(ctx.serverEntry), f)
      if (existsSync(from)) copyFileSync(from, join(outdir, f))
    }
  } finally {
    await Bun.file(entry).delete()
  }
}
