/** The bare server on Bun: `Bun.serve`, one process for each processor, which share the port. */
import cluster from 'node:cluster'
import { HTML_TYPE, hello, JSON_TYPE, notes, order, rows, TEXT_TYPE } from './answers.ts'

const { PORT, WORKERS, UPSTREAM_URL = '' } = process.env
const json = { headers: { 'content-type': JSON_TYPE } }
const html = { headers: { 'content-type': HTML_TYPE } }
const text = { headers: { 'content-type': TEXT_TYPE } }

async function posted(req: Request): Promise<Response> {
  const body: unknown = await req.json().catch(() => undefined)
  const answer = order(body)
  return answer ? new Response(answer, json) : new Response('"no order"', { ...json, status: 400 })
}

function answer(req: Request): Response | Promise<Response> {
  switch (req.url.slice(req.url.indexOf('/', 8))) {
    case '/hello':
      return new Response(hello('world'), json)
    case '/orders':
      return posted(req)
    case '/rows':
      return new Response(rows(), html)
    case '/notes.txt':
      return new Response(notes(), text)
    case '/upstream':
      return fetch(UPSTREAM_URL)
        .then((r) => r.json())
        .then((body) => new Response(JSON.stringify(body), json))
    case '/script':
      return new Response(hello('script'), json)
    default:
      return new Response('{}', { ...json, status: 404 })
  }
}

if (cluster.isPrimary) {
  for (let i = 0; i < Number(WORKERS); i++) cluster.fork()
  process.on('SIGTERM', () => {
    for (const worker of Object.values(cluster.workers ?? {})) worker?.process.kill()
    process.exit(0)
  })
} else Bun.serve({ port: Number(PORT), hostname: '127.0.0.1', reusePort: true, fetch: answer })
