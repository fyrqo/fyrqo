/** The last things a server does to an answer: the headers of its own, and the span of the request. */
import type { TraceContext } from '#config'
import type { Arrival } from './arrival.ts'
import { type Exporter, nowNanos } from './otlp.ts'

/** A request's span, with the names of OpenTelemetry's HTTP conventions: `{method} {route}` when a route matched. */
export function spanOf(
  { request, ip, startedAt }: Arrival,
  trace: TraceContext,
  route: string,
  status: number,
): Parameters<Exporter['record']>[0] {
  const url = new URL(request.url)
  const agent = request.headers.get('user-agent')
  return {
    trace,
    name: route ? `${request.method} ${route}` : request.method,
    start: startedAt,
    end: nowNanos(),
    attributes: {
      'http.request.method': request.method,
      ...(route ? { 'http.route': route } : {}),
      'url.path': url.pathname,
      'url.scheme': url.protocol.slice(0, -1),
      'server.address': url.hostname,
      'http.response.status_code': status,
      ...(ip ? { 'client.address': ip } : {}),
      ...(agent ? { 'user_agent.original': agent } : {}),
    },
    error: status >= 500,
  }
}

/** Not found rather than unauthorized or forbidden: what isn't served here doesn't say it exists. */
export const notFound = (): Response => new Response('Not Found', { status: 404 })

/** `response` with the headers `set`. `close`: its connection ends with it. */
export function withHeaders(response: Response, set: [string, string][], close: boolean): Response {
  let out = response
  const apply = (r: Response): void => {
    for (const [k, v] of set) r.headers.set(k, v)
    if (close) r.headers.set('connection', 'close')
  }
  try {
    apply(out)
  } catch {
    out = new Response(response.body, response)
    apply(out)
  }
  return out
}
