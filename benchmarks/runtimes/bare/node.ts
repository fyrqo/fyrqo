/** The bare server on Node: `node:http` in a cluster, one process for each processor. */
import cluster from 'node:cluster'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { HTML_TYPE, hello, JSON_TYPE, notes, order, rows, TEXT_TYPE } from './answers.ts'

const { PORT, WORKERS, UPSTREAM_URL = '' } = process.env

function send(res: ServerResponse, status: number, type: string, body: string | Buffer): void {
  res.writeHead(status, { 'content-type': type, 'content-length': Buffer.byteLength(body) })
  res.end(body)
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function posted(req: IncomingMessage, res: ServerResponse): void {
  let text = ''
  req.setEncoding('utf8')
  req.on('data', (part: string) => {
    text += part
  })
  req.on('end', () => {
    const answer = order(parsed(text))
    if (answer) send(res, 200, JSON_TYPE, answer)
    else send(res, 400, JSON_TYPE, '"no order"')
  })
}

async function upstream(res: ServerResponse): Promise<void> {
  const answer = await fetch(UPSTREAM_URL)
  send(res, 200, JSON_TYPE, JSON.stringify(await answer.json()))
}

const failed = (res: ServerResponse) => (): void => send(res, 502, JSON_TYPE, '"failed"')

function answer(req: IncomingMessage, res: ServerResponse): void {
  switch (req.url) {
    case '/hello':
      send(res, 200, JSON_TYPE, hello('world'))
      break
    case '/orders':
      posted(req, res)
      break
    case '/rows':
      send(res, 200, HTML_TYPE, rows())
      break
    case '/notes.txt':
      send(res, 200, TEXT_TYPE, notes())
      break
    case '/upstream':
      upstream(res).catch(failed(res))
      break
    case '/script':
      send(res, 200, JSON_TYPE, hello('script'))
      break
    default:
      send(res, 404, JSON_TYPE, '{}')
  }
}

if (cluster.isPrimary) {
  for (let i = 0; i < Number(WORKERS); i++) cluster.fork()
  process.on('SIGTERM', () => {
    for (const worker of Object.values(cluster.workers ?? {})) worker?.process.kill()
    process.exit(0)
  })
} else createServer(answer).listen(Number(PORT), '127.0.0.1')
