import type { PageProps, RequestContext } from 'fyrqo'

/** A dynamic page prerendered once per `entries` item; other slugs render on demand. */
export const prerender = { entries: () => [{ slug: 'a' }, { slug: 'b' }] }

export function loader(ctx: RequestContext<'/titles/[slug]'>) {
  return { title: `Title ${ctx.params.slug.toUpperCase()}` }
}

export const head = ({ data }: PageProps<'/titles/[slug]'>) => ({ title: data.title })

export default function Title(props: PageProps<'/titles/[slug]'>) {
  return <h1>{props.data.title}</h1>
}
