import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { compressor, createServer, type ServeOptions } from '#serve'
import { bunFiles, serveBun } from '#serve/bun'
import { type ConfigOverrides, loadConfig } from './config.ts'
import { requiredServerEnv } from './env.ts'
import { listen, listenAsync, movedNote } from './listen.ts'
import { startCommand } from './start.ts'

/**
 * What the static preview compresses with: a static host (Cloudflare, Netlify, Vercel…) always compresses, so the
 * preview does too when `server.compression` is not set (it is the setting of `fyrqo serve`, off by default, which a
 * static app does not run; without this a local Lighthouse run measured every file uncompressed). A value the app
 * sets is kept: `false` previews uncompressed, settings are used as given.
 */
export function hostCompression(
  set: ServeOptions['compression'],
): NonNullable<ServeOptions['compression']> {
  return set ?? true
}

/** Serves the production build locally, with the same server and options as production. */
export async function preview(
  root: string,
  port?: number,
  strict = false,
  overrides: ConfigOverrides = {},
  service?: string,
): Promise<void> {
  const config = await loadConfig(root, 'preview', overrides, service)
  // An app with services has no single build to preview: each service's, as `fyrqo start` runs them.
  if (!service && Object.keys(config.services).length > 0)
    return startCommand(root, [], port === undefined ? [] : ['--port', String(port)])
  const staticDir = join(config.outDir, 'static')
  const wanted = port ?? config.port + 1
  // Preview listens on localhost at its own port, with no load balancer in front: not `listen`'s addresses, and
  // no PROXY headers to read.
  const { listen: _listen, proxyProtocol: _proxied, ...served } = config.server
  const base: ServeOptions = {
    ...(served as ServeOptions),
    host: 'localhost',
    // One process: preview moves to the next port when one is taken, which a supervisor of several can't see.
    // The Rust preview runs `server.workers` threads, as production does.
    workers: 1,
    shutdown: { ...config.server.shutdown, signals: false },
    // As in production: the server does not start without its required variables.
    requiredEnv: requiredServerEnv(config.env),
    // The `compression()` plugin's code, which a production server entry carries when compression is on.
    compress: compressor,
  }
  // The header rules the build resolved (`security`, with the CSP hashes, and `headers`), as production has them.
  const serveJson = join(config.outDir, 'server', 'serve.json')
  const built = existsSync(serveJson)
    ? (JSON.parse(readFileSync(serveJson, 'utf8')) as ServeOptions).static?.headers
    : undefined
  // Static files as production serves them: the build's files are cached for good wherever `assetsPrefix` puts them.
  const files = {
    ...config.server.static,
    ...(config.app.trailingSlash ? { trailingSlash: config.app.trailingSlash } : {}),
    immutablePrefix: config.server.static?.immutablePrefix ?? config.assetsPrefix,
    ...(built ? { headers: built } : {}),
  }
  if (existsSync(staticDir) && config.adapter?.name === 'fyrqo/adapters/static') {
    // Like a static host: files first, then 404.html. Compressed like a CDN would, so local
    // Lighthouse runs match production.
    const missing = (): Response =>
      new Response(Bun.file(join(staticDir, '404.html')), {
        status: 404,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      })
    const {
      server,
      port: got,
      moved,
    } = listen(
      (p) => {
        const s = createServer(
          missing,
          {
            ...base,
            compression: hostCompression(base.compression),
            static: { ...files, dir: staticDir },
          },
          { files: bunFiles, host: 'bun' },
        )
        return Bun.serve({ port: p, hostname: 'localhost', fetch: (r) => s.fetch(r) })
      },
      wanted,
      { strict, attempts: config.portAttempts },
    )
    if (moved) console.log(movedNote(wanted, got))
    console.log(`\n  fyrqo preview (static) at ${server.url}\n`)
    return
  }
  const binary = join(
    config.outDir,
    'server',
    process.platform === 'win32' ? `${config.rust.binary}.exe` : config.rust.binary,
  )
  if (config.backend.runtime === 'rust') {
    // The real build output: the native binary, on the same options as production.
    if (!existsSync(binary))
      throw new Error('No Rust build found. Run `fyrqo build --runtime rust` first.')
    const proc = Bun.spawn([binary, '--port', String(wanted), '--host', 'localhost'], {
      env: { ...process.env, FYRQO_DIST: config.outDir },
      stdout: 'inherit',
      stderr: 'inherit',
    })
    for (const signal of ['SIGINT', 'SIGTERM'] as const)
      process.once(signal, () => proc.kill(signal))
    console.log(`\n  fyrqo preview (Rust) at http://localhost:${wanted}/\n`)
    process.exitCode = await proc.exited
    return
  }
  const entry = join(config.outDir, 'server', 'entry.js')
  if (!existsSync(entry)) throw new Error('No build found. Run `fyrqo build` first.')
  const { handler } = (await import(entry)) as {
    handler: (r: Request, p?: unknown) => Promise<Response>
  }
  const {
    server,
    port: got,
    moved,
  } = await listenAsync(
    (p) =>
      serveBun(handler, {
        ...base,
        port: p,
        static: { ...files, dir: join(config.outDir, 'client') },
      }),
    wanted,
    { strict, attempts: config.portAttempts },
  )
  if (moved) console.log(movedNote(wanted, got))
  console.log(`\n  fyrqo preview at ${server.url}\n`)
}
