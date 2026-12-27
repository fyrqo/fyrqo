/** The file that starts a server on Bun: `dist/index.js` of the Bun adapter, and of a server in Duoryn. */
import { join } from 'node:path'
import { bundleServer } from './bundle.ts'
import { startOptions } from './endpoints.ts'

interface Context {
  outDir: string
  serverEntry: string
  log: (message: string) => void
}

/**
 * Bundles `out`, which calls `serve` of the module `from` with the app. `more`: what it takes besides, as code. `quiet`:
 * the variable of a process that is a part of the server, which does not say where it listens.
 */
export async function bunEntry(
  ctx: Context,
  out: string,
  { from, serve, more = '', quiet }: { from: string; serve: string; more?: string; quiet?: string },
): Promise<void> {
  await bundleServer(
    ctx,
    `import ${JSON.stringify(Bun.resolveSync('#serve/bun-responses', import.meta.dir))}
import { handler, serveOptions } from __SERVER_ENTRY__
import { ${serve} } from ${JSON.stringify(from)}
const server = await ${serve}(
  handler,
  ${startOptions(ctx.serverEntry, "import.meta.dir + '/client'")},
  process.argv.slice(2),${more && `\n  ${more},`}
)
const { port, url, addresses = [] } = server
${
  quiet
    ? `if (process.env.${quiet}) {
  // The process that started this one says it.
} else `
    : ''
}if (port) console.log('fyrqo listening on ' + url)
else if (addresses.length) console.log('fyrqo listening on ' + addresses.join(', '))
else console.log('fyrqo: running jobs, no HTTP (--jobs only)')
`,
    ctx.outDir,
    out,
    'bun',
    [],
    true,
  )
  const file = join(ctx.outDir, out)
  ctx.log(`bun server: ${file}  (run: NODE_ENV=production bun ${file})`)
}
