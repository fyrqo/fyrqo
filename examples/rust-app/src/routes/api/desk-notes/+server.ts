import { href } from 'fyrqo'
import { route, s } from 'fyrqo/openapi'
import { error, json, notFound, type RequestContext, redirect, revalidateTag } from 'fyrqo/server'
import { linesOf } from '../../../lib/desk.ts'

/** What a handler that stays JavaScript does with its context: the stores and the session are the program's. */
export async function GET(ctx: RequestContext) {
  const does = ctx.url.searchParams.get('do') ?? ''
  const lines: string[] = []
  for await (const line of linesOf('a\n b')) lines.push(line)
  ctx.setHeader('x-lines', String(lines.length))
  switch (does) {
    case 'throw':
      throw error(409, 'taken')
    case 'return':
      return notFound('no such note')
    case 'crash':
      throw new Error('a secret of the server')
    case 'redirect':
      return redirect(href('/greet/[name]', { name: 'a b' }))
    case 'data':
      // Written by `codecs`, as `Accept` asks.
      return lines
    case 'cookies':
      ctx.cookies.set('seen', `${Number(ctx.cookies.get('seen') ?? 0) + 1}`, { maxAge: 60 })
      ctx.cookies.delete('old')
      return json([ctx.cookies.get('seen') ?? null, ctx.cookies.getAll()])
    case 'stores': {
      const { kv, kvs } = ctx
      await kv.set('desk', { lines, none: undefined }, { ttl: 60 })
      await kvs.scratch.set('desk', lines.length, { ttl: 60 })
      const found = [await kv.get('desk'), await kvs.scratch.get('desk'), await kv.get('none')]
      await kv.delete('desk')
      return json([...found, await kv.get('desk')])
    }
    case 'later': {
      ctx.defer(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10))
        await ctx.kv.set('later', 'done', { ttl: 60 })
      })
      return json(await ctx.kv.get('later'))
    }
    case 'drop':
      await revalidateTag('lines')
      return json('dropped')
    default:
      return json({
        path: ctx.path,
        route: ctx.route.id,
        locale: ctx.locale,
        locals: ctx.locals,
        params: ctx.params,
        search: ctx.url.search,
        lines,
      })
  }
}

/** The program checks the input, and the handler gets it as `route()` gives it. */
export const POST = route(
  { body: s.object({ user: s.string(), items: s.array(s.string()) }) },
  async (ctx, { body }) => {
    const all: string[] = []
    for await (const line of linesOf(body.items.join('\n'))) all.push(line)
    await ctx.session.regenerate({ owner: body.user })
    ctx.session.set('user', body.user)
    ctx.session.set('items', all)
    const items: unknown = ctx.session.get('items')
    // Changed in place: the session has it too.
    if (Array.isArray(items)) items.push('last')
    return json({ user: ctx.session.get('user'), items, used: ctx.request.bodyUsed })
  },
)

/** Signs out, in JavaScript too. */
export async function DELETE(ctx: RequestContext) {
  const had: unknown[] = [ctx.session.isNew, ctx.session.has('items'), ctx.session.get('items')]
  for await (const _ of linesOf('')) ctx.session.destroy()
  return json([...had, ctx.session.get('items') ?? null])
}
