import { cpSync } from 'node:fs'
import { join } from 'node:path'
import { type AdapterContext, bundle } from '@fyrqo/adapter-utils'

const HANDLER = `import { handler as app } from __SERVER_ENTRY__

const TEXT = /^(text\\/|application\\/(json|xml|javascript|rss\\+xml|manifest\\+json)|image\\/svg)/

export async function handler(event, context) {
  const http = event.requestContext?.http ?? {}
  const host = event.headers?.host ?? event.requestContext?.domainName ?? 'localhost'
  const url = 'https://' + host + (event.rawPath ?? '/') + (event.rawQueryString ? '?' + event.rawQueryString : '')
  const headers = new Headers(event.headers ?? {})
  if (event.cookies?.length) headers.set('cookie', event.cookies.join('; '))
  const method = http.method ?? 'GET'
  const body = event.body == null || method === 'GET' || method === 'HEAD'
    ? undefined
    : event.isBase64Encoded ? Buffer.from(event.body, 'base64') : event.body
  const response = await app(new Request(url, { method, headers, body }), { event, context })
  const outHeaders = {}
  response.headers.forEach((v, k) => { if (k !== 'set-cookie') outHeaders[k] = v })
  const type = response.headers.get('content-type') ?? ''
  const buffer = Buffer.from(await response.arrayBuffer())
  const text = TEXT.test(type)
  return {
    statusCode: response.status,
    headers: outHeaders,
    cookies: response.headers.getSetCookie(),
    body: text ? buffer.toString('utf8') : buffer.toString('base64'),
    isBase64Encoded: !text,
  }
}
`

/**
 * Builds `dist/lambda/index.mjs` (handler: `index.handler`) and `dist/lambda/client` for S3/CloudFront.
 * Route `/_fyrqo/*` and public files to S3, everything else to the function URL.
 */
export function awsLambdaAdapter(): {
  name: string
  serverTarget: 'node'
  build: (ctx: AdapterContext) => Promise<void>
} {
  return {
    name: '@fyrqo/adapter-aws-lambda',
    serverTarget: 'node',
    async build(ctx) {
      const out = join(ctx.outDir, 'lambda')
      await bundle(ctx, HANDLER, out, 'index.mjs', 'node')
      cpSync(ctx.clientDir, join(out, 'client'), { recursive: true })
      ctx.log(
        `aws lambda: ${join(out, 'index.mjs')} (handler index.handler); static files: ${join(out, 'client')}`,
      )
    },
  }
}
