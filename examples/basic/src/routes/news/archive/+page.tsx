import type { PageProps, RequestContext } from 'fyrqo'
import { s } from 'fyrqo/openapi'

export const head = { title: 'Archive · Fyrqo' }

export const search = s.object({
  page: s.integer().min(1).default(1),
  sort: s.string().default('new'),
  ref: s.string().default('nobody'),
})

/** One copy for each page and order. Whatever else is in the address (`?ref=mail`), the copy knows nothing of it. */
export const revalidate = { after: 60, query: ['page', 'sort'] }

export function loader(ctx: RequestContext<'/news/archive'>) {
  return { query: ctx.url.search, from: ctx.search.ref }
}

export default function Archive(props: PageProps<'/news/archive'>) {
  return (
    <>
      <h1>Archive</h1>
      <p>
        Page {props.search.page}, {props.search.sort} first
      </p>
      <p>
        Copy of {props.data.query}, sent by {props.data.from}
      </p>
    </>
  )
}
