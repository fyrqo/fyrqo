import type { PageProps, RequestContext } from 'fyrqo'

/** A dynamic page prerendered once per `entries()` item; other slugs render on demand. */
export const prerender = true

export function entries() {
  return [{ slug: 'a' }, { slug: 'b' }]
}

export function loader(ctx: RequestContext<'/titles/[slug]'>) {
  return { title: `Title ${ctx.params.slug.toUpperCase()}` }
}

export default function Title(props: PageProps<'/titles/[slug]'>) {
  return <h1>{props.data.title}</h1>
}
