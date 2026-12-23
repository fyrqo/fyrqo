import { error, json, notFound, type RequestContext, redirect } from 'fyrqo/server'

interface Member {
  name: string
  tags: string[]
  team: { name: string }
}

/**
 * POST /api/semantics/missing: a body that may not be what its type says. A member of a value that is not there
 * throws on both runtimes: a 500, or with `?caught` what `catch` gets of it.
 */
export async function POST(ctx: RequestContext) {
  const member: Member = await ctx.request.json()
  if (ctx.url.searchParams.get('caught') === null) return json(card(member))
  try {
    return json(card(member))
  } catch (e) {
    return json({ caught: (e as Error).name, steps: steps(member) })
  }
}

/**
 * GET /api/semantics/missing?name=x: what is not there has no JSON either, so the body is empty without a name. With
 * `?as=error` the name is the text of an answer, which has its own text without one.
 */
export function GET(ctx: RequestContext) {
  const name = ctx.url.searchParams.get('name') ?? undefined
  const as = ctx.url.searchParams.get('as')
  if (as === 'error') return error(409, name)
  if (as === 'none') return notFound(name)
  if (as === 'redirect') return redirect('/signup', name ? 308 : undefined)
  if (as === 'caught') return json(caught(name))
  return json(name === undefined ? undefined : { name })
}

function caught(text: string | undefined) {
  try {
    throw new Error(text)
  } catch (e) {
    return [(e as Error).name, (e as Error).message, String(e)]
  }
}

function card(member: Member) {
  const { name, tags, team } = member
  return {
    name: name.trim().toUpperCase(),
    tags: tags.map((tag) => tag.slice(0, 1)),
    team: team.name,
    letters: name.length,
  }
}

/** How far each way of reading gets. An argument runs before the call that then throws, but not before the lookup. */
function steps(member: Member) {
  const seen: string[] = [member?.name, member?.team?.name].map((v) => typeof v)
  let log = ''
  try {
    log += `${member.name.padStart(Number(member.tags.length), '-')};`
  } catch (e) {
    log += `${(e as Error).name};`
  }
  try {
    for (const tag of member.tags) log += `${tag};`
  } catch (e) {
    log += `${(e as Error).name};`
  }
  return { seen, log, keys: member === null ? [] : Object.keys(member) }
}
