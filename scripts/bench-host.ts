/** A real entry on disk so Bun's cluster workers can start the same server as their supervisor. */

import { join } from 'node:path'
import type { AppLike, ServeOptions } from '../packages/fyrqo/src/serve/types.ts'

const [repo, dist, port] = process.argv.slice(-3)
if (!repo || !dist || !port) throw new Error('Expected a checkout, build and port')
const { handler, serveOptions }: { handler: AppLike; serveOptions: ServeOptions } = await import(
  join(dist, 'server/entry.js')
)
const { serve }: typeof import('../packages/fyrqo/src/serve/index.ts') = await import(
  join(repo, 'packages/fyrqo/src/serve/index.ts')
)
// Both hosts use serve.json. Compression is executable code exported by the server entry.
const options: ServeOptions = await Bun.file(join(dist, 'server/serve.json')).json()
await serve(handler, {
  ...options,
  compress: serveOptions.compress,
  env: { ...process.env, ...options.env },
  port: Number(port),
  host: '127.0.0.1',
  static: { ...options.static, dir: join(dist, 'client') },
})
