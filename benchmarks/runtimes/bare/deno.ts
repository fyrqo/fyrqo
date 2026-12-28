/** The bare server on Deno: `deno serve --parallel`, which runs this file once in each thread. */

import { env } from 'node:process'
import { HTML_TYPE, hello, JSON_TYPE, notes, order, rows, TEXT_TYPE } from './answers.ts'

const { UPSTREAM_URL = '' } = env
const json = { headers: { 'content-type': JSON_TYPE } }
const html = { headers: { 'content-type': HTML_TYPE } }
const text = { headers: { 'content-type': TEXT_TYPE } }

async function posted(req: Request): Promise<Response> {
  const body: unknown = await req.json().catch(() => undefined)
  const answer = order(body)
  return answer ? new Response(answer, json) : new Response('"no order"', { ...json, status: 400 })
}

// biome-ignore lint/style/noDefaultExport: `deno serve` takes the default export
export default {
  fetch(req: Request): Response | Promise<Response> {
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
  },
}
