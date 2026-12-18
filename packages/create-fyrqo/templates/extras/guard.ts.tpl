import { json, type RequestContext } from 'fyrqo/server'

export function guard(ctx: RequestContext) {
  return ctx.session.has('userId')
}

export function GET() {
  return json({ signedIn: true }, { headers: { 'cache-control': 'no-store' } })
}
