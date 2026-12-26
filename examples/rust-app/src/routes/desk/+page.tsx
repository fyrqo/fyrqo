import type { HeadData, PageProps } from 'fyrqo'
import { error, type RequestContext, redirect } from 'fyrqo/server'
import { linesOf } from '../../lib/desk.ts'

export const head: HeadData = { title: 'Desk' }

/** JavaScript, for a page that Rust renders. */
export async function loader(ctx: RequestContext) {
  const from = ctx.url.searchParams.get('from')
  if (from === 'nobody') throw error(403, 'not for you')
  if (from === 'old') return redirect('/desk?from=new')
  const lines: string[] = []
  for await (const line of linesOf(`from ${from ?? 'here'}\n <b>&`)) lines.push(line)
  ctx.setHeader('x-loader', 'javascript')
  return { lines, app: ctx.locals.app }
}

export async function action(ctx: RequestContext) {
  const form = await ctx.request.formData()
  const lines: string[] = []
  for await (const line of linesOf(String(form.get('text') ?? ''))) lines.push(line)
  if (lines[0] === '') throw error(422, 'Write something')
  if (lines[0] === 'go') return redirect('/notes')
  return { saved: lines }
}

export default function Desk({ data, form }: PageProps<'/desk'>) {
  return (
    <form method="post">
      <h1>{data.app}</h1>
      <ul>
        {data.lines.map((line) => (
          <li>{line}</li>
        ))}
      </ul>
      <label>
        Text <input name="text" />
      </label>
      <output>{form?.saved.join(', ')}</output>
    </form>
  )
}
