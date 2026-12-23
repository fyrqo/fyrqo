/**
 * What AWS calls the function with over HTTP, as a web `Request`, and the form its answer needs. Three forms exist: a
 * function URL and an HTTP API send payload 2.0, a REST API (and an HTTP API set to it) 1.0, a load balancer one of its
 * own, close to 1.0. AWS documents them for each service.
 */
import { CHANNEL_PREFIX, FORWARDED_HEADERS } from '#config/defaults'
import { normalizedPath } from '#config/paths'
import { clientAddress, readForwarded, validHost } from '#serve/proxy'
import type { ServeOptions } from '#spec'

type One = Record<string, string | null | undefined>
type Many = Record<string, string[] | null | undefined>

/** The parts of an event that make the request. */
export interface HttpEvent {
  /** `1.0` or `2.0` from an HTTP API. */
  version?: string
  /** Payload 2.0. */
  rawPath?: string
  rawQueryString?: string
  cookies?: string[]
  /** Payload 1.0, and a load balancer. */
  path?: string
  httpMethod?: string
  headers?: One | null
  multiValueHeaders?: Many | null
  queryStringParameters?: One | null
  multiValueQueryStringParameters?: Many | null
  body?: string | null
  isBase64Encoded?: boolean
  requestContext?: {
    stage?: string
    domainName?: string
    http?: { method?: string; sourceIp?: string }
    identity?: { sourceIp?: string }
    /** Set by a load balancer. */
    elb?: unknown
  }
}

/** The settings of `server` that say which headers a proxy in front has written. */
type ProxyOptions = Pick<ServeOptions, 'forwardedHeaders' | 'trustProxy'> & {
  forwardedHost?: boolean
}

/** Each name with its values: a caller that sends lists has them all there, and only the last one in the other. */
function values(many?: Many | null, one?: One | null): [string, string[]][] {
  if (many) return Object.entries(many).map(([name, list]) => [name, list ?? []])
  return Object.entries(one ?? {}).map(([name, value]) => [name, value == null ? [] : [value]])
}

function headersOf(event: HttpEvent): Headers {
  const headers = new Headers()
  for (const [name, list] of values(event.multiValueHeaders, event.headers)) {
    if (list.length === 0) continue
    // A REST API keeps the capitals of the names, so one header can come under two of them.
    const before = headers.get(name)
    const all = before === null ? list : [before, ...list]
    const value = all.join(name.toLowerCase() === 'cookie' ? '; ' : ', ')
    // A header holds bytes: letters beyond them are read as theirs, as on a server of your own.
    const letters = /[\u0100-\uffff]/.test(value)
    headers.set(name, letters ? Buffer.from(value).toString('latin1') : value)
  }
  if (event.cookies?.length) headers.set('cookie', event.cookies.join('; '))
  return headers
}

function pathOf(event: HttpEvent): string {
  let path = event.rawPath ?? event.path ?? '/'
  const stage = event.requestContext?.stage
  // An HTTP API has the name of its stage in the path, a REST API has not.
  if (stage && stage !== '$default' && (event.rawPath !== undefined || event.version)) {
    const prefix = `/${stage}`
    if (path === prefix || path.startsWith(`${prefix}/`)) path = path.slice(prefix.length) || '/'
  }
  // Some callers send the path decoded: what a URL would end at, drop or read as `/` is written as it was.
  return path.replace(/[?#\\\s]|%(?![\da-f]{2})/gi, encodeURIComponent)
}

function queryOf(event: HttpEvent): string {
  if (event.rawPath !== undefined) return event.rawQueryString ?? ''
  const pairs = values(event.multiValueQueryStringParameters, event.queryStringParameters).flatMap(
    ([name, list]) => list.map((value) => [name, value]),
  )
  // A load balancer sends names and values as the browser wrote them, the others decoded.
  return event.requestContext?.elb
    ? pairs.map((pair) => pair.join('=')).join('&')
    : new URLSearchParams(pairs).toString()
}

/** The request that `event` holds and the visitor's address; `refused`: the answer to one that the app does not get. */
interface Asked {
  request: Request
  clientAddress: string | undefined
  refused: Response | undefined
}

/** What `event` asks, or `undefined` when it is no HTTP request. */
export function toRequest(event: HttpEvent, options: ProxyOptions = {}): Asked | undefined {
  if (event.rawPath === undefined && event.path === undefined) return undefined
  const { http, identity, elb, domainName } = event.requestContext ?? {}
  const headers = headersOf(event)
  // Who asked AWS. It ends `X-Forwarded-For` too, after what the proxies in front of AWS wrote.
  const own = readForwarded(headers, true, 'x-forwarded').for.at(-1)
  const source = elb ? own : (http?.sourceIp ?? identity?.sourceIp)
  // Only a load balancer can be asked without TLS.
  let protocol = elb && headers.get('x-forwarded-proto') === 'http' ? 'http' : 'https'
  let host = headers.get('host') ?? domainName ?? 'localhost'
  // It becomes a part of the address, where anything else would choose another path.
  const named = validHost(host)
  if (!named) host = 'localhost'
  let visitor = source
  const trust = options.trustProxy ?? false
  if (trust !== false && trust !== 0) {
    const family = options.forwardedHeaders ?? FORWARDED_HEADERS
    const forwarded = readForwarded(headers, trust, family)
    if (forwarded.for.at(-1) === source) forwarded.for.pop()
    visitor = clientAddress(forwarded, source, trust)
    if (forwarded.proto === 'http' || forwarded.proto === 'https') protocol = forwarded.proto
    if (forwarded.host && validHost(forwarded.host))
      if (options.forwardedHost || family === 'forwarded') host = forwarded.host
  }
  const query = queryOf(event)
  const method = http?.method ?? event.httpMethod ?? 'GET'
  const body = method === 'GET' || method === 'HEAD' ? undefined : event.body || undefined
  const request = new Request(`${protocol}://${host}${pathOf(event)}${query && `?${query}`}`, {
    method,
    headers,
    ...(body ? { body: event.isBase64Encoded ? Buffer.from(body, 'base64') : body } : {}),
  })
  const refused = named ? refuseChannel(request) : unnamed()
  return { request, clientAddress: visitor, refused }
}

/** `set-cookie` in another mix of capitals for each cookie: a caller that takes one value a name sends them all then. */
function cookieName(nth: number): string {
  const letters = [...'setcookie'].map((c, at) => ((nth >> at) & 1 ? c.toUpperCase() : c)).join('')
  return `${letters.slice(0, 3)}-${letters.slice(3)}`
}

/** The status and headers of `response`, as the caller that sent `event` reads them. */
export function answerHead(event: HttpEvent, response: Response): Record<string, unknown> {
  const statusCode = response.status
  const cookies = response.headers.getSetCookie()
  const headers = [...response.headers].filter(([name]) => name !== 'set-cookie')
  if (event.rawPath !== undefined)
    return { statusCode, headers: Object.fromEntries(headers), cookies }
  // A load balancer reads lists only when it is set to send them.
  if (event.requestContext?.elb && !event.multiValueHeaders)
    return {
      statusCode,
      headers: Object.fromEntries([...headers, ...cookies.map((c, i) => [cookieName(i), c])]),
    }
  const lists = headers.map(([name, value]) => [name, [value]])
  if (cookies.length > 0) lists.push(['set-cookie', cookies])
  return { statusCode, multiValueHeaders: Object.fromEntries(lists) }
}

/** The answer to a request whose `Host` is none, the same as from the servers of your own. */
const unnamed = (): Response =>
  new Response('Bad Request: invalid Host header', {
    status: 400,
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  })

/**
 * The answer to a client that opens a realtime channel, `undefined` for any other request. A function answers and ends,
 * so the client would wait for the first event until the function's timeout, and then connect again.
 */
function refuseChannel(request: Request): Response | undefined {
  // The spelling that the app's own routing reads.
  if (!normalizedPath(new URL(request.url).pathname).startsWith(CHANNEL_PREFIX)) return undefined
  return Response.json(
    {
      type: 'about:blank',
      title: 'Not Implemented',
      status: 501,
      detail: 'AWS Lambda keeps no connection open, so realtime channels need another host.',
    },
    { status: 501, headers: { 'content-type': 'application/problem+json' } },
  )
}
