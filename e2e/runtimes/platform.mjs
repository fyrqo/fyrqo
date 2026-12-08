// Real Node playing the host. Usage: node platform.mjs lambda|netlify <function file> <static dir> <port>

import { readFile, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, join, normalize } from 'node:path'

const [kind, fnFile, staticDir, port] = process.argv.slice(2)
const fn = await import(fnFile)
const TYPES = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.html': 'text/html; charset=utf-8',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
}
async function staticFile(path) {
  // What the CDN does: exact files, and prerendered pages (`/about` → about.html, Netlify pretty URLs).
  for (const p of path === '/' ? ['/index.html'] : [path, `${path}.html`]) {
    const f = normalize(join(staticDir, decodeURIComponent(p)))
    if (!f.startsWith(staticDir)) return null
    const s = await stat(f).catch(() => null)
    if (s?.isFile())
      return { body: await readFile(f), type: TYPES[extname(f)] ?? 'application/octet-stream' }
  }
  return null
}
createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`)
  const chunks = []
  for await (const c of req) chunks.push(c)
  const raw = Buffer.concat(chunks)
  if (req.method === 'GET' || req.method === 'HEAD') {
    const f = await staticFile(url.pathname)
    if (f) {
      res.writeHead(200, { 'content-type': f.type })
      return res.end(req.method === 'HEAD' ? undefined : f.body)
    }
  }
  if (kind === 'lambda') {
    const headers = Object.fromEntries(
      Object.entries(req.headers)
        .filter(([k]) => k !== 'cookie')
        .map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : v]),
    )
    const event = {
      version: '2.0',
      rawPath: url.pathname,
      rawQueryString: url.search.slice(1),
      headers,
      cookies: req.headers.cookie ? req.headers.cookie.split('; ') : undefined,
      requestContext: { http: { method: req.method }, domainName: req.headers.host },
      body: raw.length ? raw.toString('base64') : undefined,
      isBase64Encoded: raw.length > 0,
    }
    const out = await fn.handler(event, {})
    res.writeHead(out.statusCode, {
      ...out.headers,
      ...(out.cookies?.length ? { 'set-cookie': out.cookies } : {}),
    })
    return res.end(out.isBase64Encoded ? Buffer.from(out.body, 'base64') : out.body)
  }
  // Netlify Functions v2: (Request, Context) => Response
  const request = new Request(url, {
    method: req.method,
    headers: req.headers,
    body: raw.length && req.method !== 'GET' && req.method !== 'HEAD' ? raw : undefined,
  })
  const pending = []
  const response = await fn.default(request, {
    waitUntil: (p) => pending.push(p),
    geo: {},
    ip: '127.0.0.1',
  })
  res.writeHead(response.status, Object.fromEntries(response.headers))
  if (response.body && req.method !== 'HEAD') for await (const c of response.body) res.write(c)
  res.end()
}).listen(Number(port), () => console.log('ready', kind, port))
