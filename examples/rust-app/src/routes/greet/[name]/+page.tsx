import { greet, stats } from 'rust:rust_app_server'
import type { HeadData, PageProps } from 'fyrqo'
import type { RequestContext } from 'fyrqo/server'

/** The loader calls the crate: an addon in dev, a direct call in the Rust binary. */
export async function loader(ctx: RequestContext) {
  const name = ctx.params.name ?? ''
  return { message: await greet(name), stats: await stats(name) }
}

type Props = PageProps<Awaited<ReturnType<typeof loader>>>

export const head = ({ data }: Props): HeadData => ({ title: data.message })

export default function Greet({ data }: Props) {
  return (
    <>
      <h1>{data.message}</h1>
      <p>
        {data.stats.words} word{data.stats.words === 1 ? '' : 's'}, {data.stats.chars} characters,
        counted in Rust.
      </p>
      <p>
        <a href="/">Home</a>
      </p>
    </>
  )
}
