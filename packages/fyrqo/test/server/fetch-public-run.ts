/**
 * Runs in each runtime, bundled by `fetch-public.test.ts`: what `fetchPublic` does over real sockets, as JSON. The names
 * are looked up in a list, and the public addresses it gives are servers on 127.0.0.1. The environment names a proxy.
 */

import { Buffer } from 'node:buffer'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createServer as createSecure } from 'node:https'
import type { AddressInfo, Server } from 'node:net'
import { brotliCompressSync, deflateRawSync, deflateSync, gzipSync } from 'node:zlib'
import { publicFetch } from '../../src/server/fetch-public.ts'
import { configureFetch } from '../../src/server/outbound.ts'
import { hostNet, type Net } from '../../src/server/public-net.ts'

const text = 'one two three '.repeat(200)
const seen: string[] = []
/** Where `/to?n=0`, `/to?n=1`… redirect to, and with which status. */
const moves: { at: string; as: number }[] = []

function answer(req: IncomingMessage, res: ServerResponse): void {
  const { pathname, searchParams } = new URL(req.url ?? '/', 'http://x')
  seen.push(`${req.headers.host}${pathname}`)
  const coded = (coding: string, body: Uint8Array): void => {
    res.writeHead(200, { 'content-encoding': coding }).end(body)
  }
  const move = pathname === '/to' ? moves[Number(searchParams.get('n'))] : undefined
  if (move) res.writeHead(move.as, { location: move.at }).end('moved')
  else if (pathname === '/gzip') coded('gzip', gzipSync(text))
  else if (pathname === '/deflate') coded('deflate', deflateSync(text))
  else if (pathname === '/raw') coded('deflate', deflateRawSync(text))
  else if (pathname === '/br') coded('br', brotliCompressSync(text))
  else if (pathname === '/broken') coded('gzip', gzipSync(text).subarray(0, 40))
  else if (pathname === '/bomb') coded('gzip', gzipSync(new Uint8Array(20_000_000)))
  else if (pathname === '/empty') res.writeHead(204).end()
  // Without an end: who lets it go has to close the connection.
  else if (pathname === '/odd' || pathname === '/reset') {
    res.writeHead(pathname === '/odd' ? 999 : 205)
    const more = setInterval(() => res.write('more'), 5)
    res.on('close', () => {
      clearInterval(more)
      seen.push('closed')
    })
  } else if (pathname === '/cut') {
    res.writeHead(200, { 'content-length': '100' }).write('start')
    setTimeout(() => res.destroy(), 20)
  } else if (pathname.startsWith('/switch')) {
    const headers = {
      '/switch': 'connection: upgrade\r\nupgrade: x\r\n',
      '/switch-connection': 'connection: upgrade\r\n',
      '/switch-upgrade': 'upgrade: x\r\n',
    }[pathname]
    req.socket.write(`HTTP/1.1 101 Switching Protocols\r\n${headers ?? ''}\r\n`)
    req.socket.on('close', () => seen.push('closed'))
  } else if (pathname === '/never') return
  else {
    const chunks: Uint8Array[] = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      const { host, authorization, cookie } = req.headers
      const length = req.headers['content-length']
      const sni: unknown = Reflect.get(req.socket, 'servername')
      const body = Buffer.concat(chunks).toString()
      const { method, url } = req
      res.writeHead(200, 'Fine', { 'content-type': 'application/json', 'x-many': ['a', 'b'] })
      res.write(JSON.stringify({ method, url, host }).slice(0, -1))
      res.end(`,${JSON.stringify({ sni, authorization, cookie, length, body }).slice(1)}`)
    })
  }
}

const listen = (server: Server): Promise<number> =>
  new Promise((go) => {
    server.listen(0, '127.0.0.1', () => go((server.address() as AddressInfo).port))
  })

/** A `101` with the headers of a switch, with one of them, and without. */
export const SWITCHES = ['switch', 'switch-connection', 'switch-upgrade', 'switch-bare']

const PUBLIC = '93.184.216.34'
const CLOSED = '93.184.216.35'
const names: Record<string, string[]> = {
  'example.test': [PUBLIC],
  'other.test': [PUBLIC],
  'second.test': [CLOSED, PUBLIC],
  'six.test': ['2606:4700:4700::1111', PUBLIC],
  'mixed.test': [PUBLIC, '10.0.0.1'],
  'private.test': ['192.168.1.1'],
  'zone.test': ['fe80::1%eth0'],
  'mapped.test': ['::ffff:127.0.0.1'],
  'none.test': [],
}

export async function run(cert: string, key: string): Promise<Record<string, unknown>> {
  const found = hostNet()
  if (!found) throw new Error('no net here')
  const plain = createServer(answer)
  const secure = createSecure({ cert, key }, answer)
  const [http, https] = [await listen(plain), await listen(secure)]
  const closed = createServer()
  const nobody = await listen(closed)
  await new Promise((go) => closed.close(go))
  const asked: string[] = []
  const dialled: string[] = []
  let trust: string | undefined = cert
  const net: Net = {
    ...found,
    lookup: async (name) => {
      asked.push(name)
      if (name === 'slow.test') await new Promise((go) => setTimeout(go, 3000))
      // Public when it is asked for the first time, and this machine from then on.
      if (name === 'turns.test')
        return [asked.filter((n) => n === name).length === 1 ? PUBLIC : '127.0.0.1']
      const addresses = names[name]
      if (!addresses) throw new Error('ENOTFOUND')
      return addresses
    },
    dial: (address, port) => {
      dialled.push(address)
      const to = port === 443 ? https : http
      return {
        host: '127.0.0.1',
        port: address === CLOSED ? nobody : to,
        ...(trust && { ca: trust }),
      }
    },
  }
  const fetch = publicFetch(() => net)
  const causes: Record<string, string> = {}
  const out: Record<string, unknown> = { causes }
  const about = (e: unknown): string => {
    if (!(e instanceof Error)) return String(e)
    return e.message === 'fetch failed' ? `${e.name}: fetch failed` : `${e.name}: ${e.message}`
  }
  const shown = async (res: Response): Promise<unknown> => {
    const body = await res.text()
    return body.startsWith('{') ? JSON.parse(body) : body === text ? 'the text' : body
  }
  const row = async (name: string, url: string, init?: object): Promise<void> => {
    for (const list of [seen, asked, dialled]) list.length = 0
    let got: unknown
    try {
      got = await shown(await fetch(url, init))
    } catch (e) {
      got = about(e)
      if (e instanceof Error && e.cause instanceof Error) causes[name] = e.cause.message
    }
    out[name] = { got, seen: [...seen], asked: [...asked], dialled: [...dialled] }
  }
  const to = (at: string, as = 302, host = 'example.test'): string =>
    `http://${host}/to?n=${moves.push({ at, as }) - 1}`

  await row('http', 'http://example.test/a?b=c#d')
  await row('port in the name', 'http://example.test:8080/')
  await row('port 0', 'http://example.test:0/')
  await row('port 0 of https', 'https://example.test:0/')
  await row('to port 0', to('http://example.test:0/'))
  await row('https', 'https://example.test/')
  await row('https, a name that the certificate has not', 'https://other.test/')
  trust = undefined
  await row('https, an unknown authority', 'https://example.test/')
  trust = cert
  await row('an address in the URL', `http://${PUBLIC}/`)
  await row('the next address', 'http://second.test/')
  await row('IPv4 first', 'http://six.test/')
  for (const name of ['mixed', 'private', 'zone', 'mapped', 'none', 'unknown'])
    await row(name, `http://${name}.test/`)
  await row('a name that turns', 'http://turns.test/')
  await row('localhost', 'http://localhost/')
  await row('a private address', 'http://0x7f.1/')
  await row('to a private address', to('http://169.254.169.254/latest/'))
  await row('to a private name', to('https://private.test/'))
  await row('to a name that turns', to(to('http://turns.test/', 302, 'turns.test')))
  await row('to another scheme', to('file:///etc/passwd'))
  await row('to itself, for ever', to(`/to?n=${moves.length}`))
  const headers = { authorization: 'Bearer t', cookie: 'a=1', host: 'inner.test' }
  await row('to the same origin', to('/x'), { headers })
  await row('to another origin', to('https://example.test/'), { headers })
  const post = { method: 'POST', body: 'words' }
  await row('post', 'http://example.test/', post)
  await row('post without a body', 'http://example.test/', { method: 'POST' })
  await row('post, 307', to('/', 307), post)
  await row('post, 303', to('/', 303), post)
  const endless = { ...post, duplex: 'half', body: new ReadableStream({}) }
  await row('a body that never ends', 'http://example.test/', {
    ...endless,
    signal: AbortSignal.timeout(100),
  })
  await row('redirect: error', to('/'), { redirect: 'error' })
  await row('redirect: manual', to('http://10.0.0.1/'), { redirect: 'manual' })
  for (const coding of ['gzip', 'deflate', 'raw', 'br', 'broken', 'empty', 'cut'])
    await row(coding, `http://example.test/${coding}`)
  for (const name of ['odd', 'reset', ...SWITCHES]) {
    await row(name, `http://example.test/${name}`)
    await new Promise((go) => setTimeout(go, 200))
    out[`${name}, later`] = [...seen]
  }
  await row('head', 'http://example.test/gzip', { method: 'HEAD' })
  await row('signal', 'http://example.test/never', { signal: AbortSignal.timeout(100) })
  await row('signal while the name is looked up', 'http://slow.test/', {
    signal: AbortSignal.timeout(100),
  })
  await row('signal that is over', 'http://example.test/', { signal: AbortSignal.abort() })
  for (const name of ['proxy', 'dispatcher', 'unix', 'tls', 'client', 'agent', 'verbose'])
    await row(`option ${name}`, 'http://example.test/', { [name]: 'http://127.0.0.1:1' })
  configureFetch({ responseBytes: 1000, allow: ['example.test'], timeoutMs: 200 })
  await row('responseBytes', 'http://example.test/bomb')
  await row('allow', 'http://other.test/')
  await row('timeoutMs', 'http://example.test/never')
  configureFetch(undefined)

  const res = await fetch('http://example.test/a?b=c#d')
  const { status, statusText, url, redirected, ok } = res
  out['the answer'] = { status, statusText, url, redirected, ok, many: res.headers.get('x-many') }
  await res.body?.cancel()
  const hostless = publicFetch(() => undefined)
  out.hostless = await hostless('http://example.test/').catch(about)
  plain.close()
  secure.close()
  return out
}

const [cert, key] = [process.env.FYRQO_TEST_CERT, process.env.FYRQO_TEST_KEY]
if (cert && key) {
  const out = await run(cert, key)
  await new Promise((go) => process.stdout.write(`\n${JSON.stringify(out)}\n`, go))
  process.exit(0)
}
