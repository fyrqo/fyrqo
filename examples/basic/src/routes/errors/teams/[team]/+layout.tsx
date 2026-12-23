import type { LayoutProps, RequestContext } from 'fyrqo'

/**
 * Only for the team's members, the error pages of this folder too. `?as=` stands in for a session: `bun run e2e:rust`
 * asks both runtimes as a visitor, a member and a member of another team.
 */
export async function guard(ctx: RequestContext) {
  return ctx.url.searchParams.get('as') === ctx.params.team
}

/** Guessing is slowed down, at the addresses in this folder that do not exist as well: they ask the guard too. */
export const rules = { rateLimit: { limit: 14, window: 3600 } }

async function greet(ctx: RequestContext) {
  return { locals: { greeting: `Hello, member of ${ctx.params.team}` } }
}

export const before = [greet]

export async function loader(ctx: RequestContext) {
  return { greeting: String(ctx.locals.greeting), members: ['Ada', 'Grace'] }
}

export default function Team(props: LayoutProps<'/errors/teams/[team]'>) {
  return (
    <section class="team">
      <p>{props.data.greeting}</p>
      <p>Members: {props.data.members.join(', ')}</p>
      {props.children}
    </section>
  )
}
