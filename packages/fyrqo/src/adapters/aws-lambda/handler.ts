import { join } from 'node:path'
import { LAMBDA_ANSWER_MARGIN } from '#config/defaults-hosts'

/**
 * The Lambda function: payload v2 events in, a web `Request` to the app, the response back. `handler` returns the whole
 * answer: text bodies go as UTF-8, everything else (binary, or already encoded) as base64. `stream` is for a function
 * URL in `RESPONSE_STREAM` mode: the answer goes out as the app writes it.
 *
 * Lambda stops the process when the function ends, so both end when the work handed to `waitUntil` is done: `handler`
 * answers after it, `stream` before it.
 * `__SERVER_ENTRY__` is replaced with the server bundle when it is built.
 */
export const HANDLER = `import { pipeline } from 'node:stream/promises'
import { handler as app } from __SERVER_ENTRY__
import { background } from ${JSON.stringify(join(import.meta.dir, '..', 'utils', 'background.ts'))}

const TEXT = /^(text\\/|application\\/(json|xml|javascript|rss\\+xml|manifest\\+json)|image\\/svg)/

/** Answers with \`run\`, and waits for the work it hands over, also when the answer breaks off. */
async function finish(context, run) {
  const work = background()
  try {
    return await run(work.waitUntil)
  } finally {
    // Up to the function's timeout, less what the answer itself needs.
    const left = context?.getRemainingTimeInMillis?.()
    await work.done(left === undefined ? undefined : Math.max(0, left - ${LAMBDA_ANSWER_MARGIN}))
  }
}

async function answer(event, context, waitUntil) {
  const platform = { event, context, waitUntil }
  if(!event.requestContext && event.source==='aws.events' && event['detail-type']==='Scheduled Event'){
    await app.jobs?.scheduled(Date.now(), platform)
    return {}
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
  const response = await app(new Request(url, { method, headers, body }), { ...platform, clientAddress: http.sourceIp })
  const outHeaders = {}
  response.headers.forEach((v, k) => { if (k !== 'set-cookie') outHeaders[k] = v })
  return { response, head: { statusCode: response.status, headers: outHeaders, cookies: response.headers.getSetCookie() } }
}

export const handler = (event, context) => finish(context, async (waitUntil) => {
  const { response, head } = await answer(event, context, waitUntil)
  if (!response) return
  const type = response.headers.get('content-type') ?? ''
  const buffer = Buffer.from(await response.arrayBuffer())
  // A body the app already encoded (gzip...) is bytes, whatever its type: decoding it as UTF-8 breaks it.
  const encoding = response.headers.get('content-encoding')
  const text = TEXT.test(type) && (!encoding || encoding === 'identity')
  return { ...head, body: buffer.toString(text ? 'utf8' : 'base64'), isBase64Encoded: !text }
})

// \`awslambda\` is a global of Lambda's Node runtime.
export const stream = globalThis.awslambda?.streamifyResponse((event, out, context) => finish(context, async (waitUntil) => {
  const { response, head } = await answer(event, context, waitUntil)
  const to = response ? awslambda.HttpResponseStream.from(out, head) : out
  // The status and headers go out with the first write, also those of an answer without a body.
  if (response) to.write('')
  // Left open when the body breaks off: AWS's runtime reports the error through it, and ends the process without it.
  if (response?.body) await pipeline(response.body, to, { end: false })
  to.end()
}))
`
