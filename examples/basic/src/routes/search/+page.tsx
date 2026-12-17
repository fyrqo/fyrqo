import { For, href, type PageProps, type RequestContext } from 'fyrqo'
import { s } from 'fyrqo/openapi'

export const head = { title: 'Search · Fyrqo' }

/**
 * The query string, parsed and typed: `ctx.search` in the loader, `props.search` in the page.
 * A bad value (`?page=0`) falls back to its default instead of failing the page.
 */
export const search = s.object({
  q: s.string().optional(),
  page: s.integer().min(1).default(1),
})

const topics = ['Signals', 'Islands', 'Routing', 'Rust runtime', 'Realtime']

export function loader(ctx: RequestContext<'/search'>) {
  const q = (ctx.search.q ?? '').toLowerCase()
  const hits = topics.filter((t) => t.toLowerCase().includes(q))
  return { hits }
}

export default function Search(props: PageProps<'/search'>) {
  const next = href('/search', {}, { search: { q: props.search.q, page: props.search.page + 1 } })
  return (
    <>
      <h1>Search</h1>
      <form>
        <label>
          Topic <input name="q" value={props.search.q ?? ''} />
        </label>
      </form>
      <p class="page">Page {props.search.page}</p>
      {/* Keyed rows (the TS and Rust servers render them alike): the item and its position are accessors. */}
      <ol>
        <For each={props.data.hits} key={(t) => t} fallback={<li>No topics</li>}>
          {(t, i) => (
            <li>
              {i() + 1}. {t()}
            </li>
          )}
        </For>
      </ol>
      <a href={next}>Next page</a> <a href={href('/about', {}, { hash: 'top' })}>About</a>
    </>
  )
}
