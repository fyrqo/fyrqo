/**
 * The Lambda function: payload v2 events in, a web `Request` to the app, the response back. Text
 * bodies go as UTF-8, everything else (binary, or already encoded) as base64.
 * `__SERVER_ENTRY__` is replaced with the server bundle when it is built.
 */
export const HANDLER = `import { handler as app } from __SERVER_ENTRY__

const TEXT = /^(text\\/|application\\/(json|xml|javascript|rss\\+xml|manifest\\+json)|image\\/svg)/

export async function handler(event, context) {
  if(!event.requestContext && event.source==='aws.events' && event['detail-type']==='Scheduled Event'){
    await app.jobs?.scheduled(Date.now(),{event,context})
    return
  }
  const http = event.requestContext?.http ?? {}
  const host = event.headers?.host ?? event.requestContext?.domainName ?? 'localhost'
  const stage = event.requestContext?.stage
  let path = event.rawPath ?? '/'
  if (stage && stage !== '$default') {
    const prefix = '/' + stage
    if (path === prefix || path.startsWith(prefix + '/')) path = path.slice(prefix.length) || '/'
  }
  const url = 'https://' + host + path + (event.rawQueryString ? '?' + event.rawQueryString : '')
  const headers = new Headers(event.headers ?? {})
  if (event.cookies?.length) headers.set('cookie', event.cookies.join('; '))
  const method = http.method ?? 'GET'
  const body = event.body == null || method === 'GET' || method === 'HEAD'
    ? undefined
    : event.isBase64Encoded ? Buffer.from(event.body, 'base64') : event.body
  const response = await app(new Request(url, { method, headers, body }), { event, context, clientAddress: http.sourceIp })
  const outHeaders = {}
  response.headers.forEach((v, k) => { if (k !== 'set-cookie') outHeaders[k] = v })
  const type = response.headers.get('content-type') ?? ''
  const buffer = Buffer.from(await response.arrayBuffer())
  // A body the app already encoded (gzip...) is bytes, whatever its type: decoding it as UTF-8 breaks it.
  const encoding = response.headers.get('content-encoding')
  const text = TEXT.test(type) && (!encoding || encoding === 'identity')
  return {
    statusCode: response.status,
    headers: outHeaders,
    cookies: response.headers.getSetCookie(),
    body: text ? buffer.toString('utf8') : buffer.toString('base64'),
    isBase64Encoded: !text,
  }
}
`
