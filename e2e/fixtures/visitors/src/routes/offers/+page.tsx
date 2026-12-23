import type { PageProps } from 'fyrqo'
import { type RequestContext, sleep } from 'fyrqo/server'

/** One copy for everybody in a language: it is made without the visitor who happens to ask first. */
export const revalidate = 60

export async function loader(ctx: RequestContext) {
  await sleep(5)
  return {
    guest: ctx.cookies.get('guest') ?? 'Offers for everybody',
    local: String(ctx.locals.guest ?? ''),
  }
}

export default function Offers({ data }: PageProps<'/offers'>) {
  return (
    <p>
      {data.guest} {data.local}
    </p>
  )
}
