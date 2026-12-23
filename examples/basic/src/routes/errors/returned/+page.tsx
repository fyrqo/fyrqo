import type { RequestContext } from 'fyrqo'
import { error, notFound, redirect } from 'fyrqo/server'

export const head = { title: 'Returned answers' }

const taken = () => error(409, 'Taken')

/** An answer this app gives without throwing it: `?as=` picks how. */
async function answer(as: string | null) {
  const away = redirect('/counter', 307)
  if (as === 'variable') return away
  if (as === 'try') {
    // A `catch` around it catches what is thrown, not what is returned.
    try {
      return error(403, 'Members only')
    } catch {
      return null
    }
  }
  if (as === 'caught') {
    try {
      throw taken()
    } catch (e) {
      return e
    }
  }
  return as === 'choice' ? notFound('No such member') : null
}

/**
 * `error()`, `notFound()` and `redirect()` count the same returned or thrown: a guard, a loader and an action that
 * return one answer with it, and the page is not rendered. `bun run e2e:rust` compares both runtimes.
 */
export async function guard(ctx: RequestContext) {
  if (ctx.url.searchParams.get('at') === 'guard') return answer(ctx.url.searchParams.get('as'))
  return true
}

export async function loader(ctx: RequestContext) {
  if (ctx.url.searchParams.get('at') !== 'loader') return null
  try {
    return await answer(ctx.url.searchParams.get('as'))
  } catch {
    return null
  }
}

export async function action(ctx: RequestContext) {
  const refusal = await answer(ctx.url.searchParams.get('as'))
  if (refusal) return refusal
  return { ok: true }
}

export default function Returned() {
  return <h1>Nothing was returned</h1>
}
