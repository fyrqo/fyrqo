/** The hosts from npm that the tests run builds on: installed once, outside the app. */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const tools = join(import.meta.dir, '..', '..', '.fyrqo', 'runtimes')

/** `wrangler dev` for a build: its generated config, under Node when installed (else Bun). */
export function wranglerDev(out: string, port: number): string[] {
  const config = join(out, 'cloudflare', 'wrangler.json')
  const args = ['dev', '-c', config, '--port', String(port)]
  return Bun.which('node')
    ? [join(tools, 'node_modules', '.bin', 'wrangler'), ...args]
    : [process.execPath, join(tools, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), ...args]
}

/** Installs wrangler and edge-runtime when they are not there yet. */
export function ensureTools(): void {
  if (
    existsSync(join(tools, 'node_modules', 'wrangler')) &&
    existsSync(join(tools, 'node_modules', 'edge-runtime'))
  )
    return
  mkdirSync(tools, { recursive: true })
  writeFileSync(join(tools, 'package.json'), '{"private":true,"type":"module"}')
  const r = Bun.spawnSync(['bun', 'add', 'wrangler@4', 'edge-runtime@4'], {
    cwd: tools,
    stdout: 'ignore',
    stderr: 'inherit',
  })
  if (r.exitCode !== 0) throw new Error('Installing wrangler and edge-runtime failed')
}
