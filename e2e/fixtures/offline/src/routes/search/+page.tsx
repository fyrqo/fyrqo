import type { PageProps } from 'fyrqo'
import type { RequestContext } from 'fyrqo/server'

export const loader = (ctx: RequestContext) => ({ q: ctx.url.searchParams.get('q') ?? '' })

export default ({ data }: PageProps<'/search'>) => <h1>Found {data.q}</h1>
