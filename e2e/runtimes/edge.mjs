// Vercel's Edge Runtime (the edge-runtime package) behind Vercel's filesystem routing.
// Usage: node edge.mjs <function script> <.vercel/output/static> <port>

import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname, join } from 'node:path'
import { EdgeRuntime, runServer } from 'edge-runtime'

const [, , fnFile, staticDir, port] = process.argv
const runtime = new EdgeRuntime({
  initialCode:
    readFileSync(fnFile, 'utf8') +
    `
addEventListener('fetch', (event) => event.respondWith(globalThis.__vercel(event.request, { waitUntil: (p) => event.waitUntil(p) })))`,
})
const TYPES = {
  '.js': 'text/javascript',
  '.svg': 'image/svg+xml',
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
}
const config = JSON.parse(readFileSync(join(staticDir, '..', 'config.json'), 'utf8'))
const overrides = Object.fromEntries(
  Object.entries(config.overrides ?? {}).map(([f, o]) => [`/${o.path}`, f]),
)
const edge = await runServer({ runtime, port: Number(port) + 1 })
const { createServer } = await import('node:http')
createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x')
  // Vercel's { handle: 'filesystem' } step: static files and overrides first.
  const file = overrides[url.pathname] ?? url.pathname.slice(1)
  const path = join(staticDir, file)
  if (
    (req.method === 'GET' || req.method === 'HEAD') &&
    file &&
    existsSync(path) &&
    statSync(path).isFile()
  ) {
    res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' })
    return res.end(req.method === 'HEAD' ? undefined : readFileSync(path))
  }
  const chunks = []
  for await (const c of req) chunks.push(c)
  const r = await fetch(edge.url + req.url.slice(1), {
    method: req.method,
    headers: req.headers,
    body: chunks.length ? Buffer.concat(chunks) : undefined,
    redirect: 'manual',
  })
  res.writeHead(r.status, Object.fromEntries(r.headers))
  if (r.body && req.method !== 'HEAD') for await (const c of r.body) res.write(c)
  res.end()
}).listen(Number(port), () => console.log('ready'))
