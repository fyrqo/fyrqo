import dayjs from 'dayjs'
import { error, json, type RequestContext } from 'fyrqo/server'
import { lexer, marked } from 'marked'
import { render, titleOf, weekOf } from '../../../lib/notes.ts'

const LINES = ['*one*', 'two & three', '', '`ünï` 🎉']

/** One line of a list, or an error the client sees. */
function lineAt(index: string): string {
  if (!/^\d$/.test(index)) error(400, 'which line?')
  return render(LINES[Number(index)] ?? error(404, 'no such line'))
}

/** GET /api/javascript?date=…&line=…: npm packages on the Rust runtime (docs/guide/rust-backend.md). */
export async function GET(ctx: RequestContext) {
  const date = ctx.url.searchParams.get('date') ?? '2026-01-31'
  const line = ctx.url.searchParams.get('line')
  if (line !== null) return json({ html: lineAt(line) })
  return json({
    title: titleOf(LINES[0] ?? ''),
    html: render(LINES.join('\n\n')),
    inline: await marked.parseInline(LINES[1] ?? '', { gfm: false }),
    each: LINES.map((text) => ({ text, tokens: lexer(text).length })),
    week: await weekOf(date),
    year: dayjs(date).year(),
    valid: dayjs(date).isValid(),
    values: [dayjs(date).diff(date), dayjs('no date').valueOf(), dayjs(date).isBefore(date)],
  })
}

/** POST: a value of the request, in and out. */
export async function POST(ctx: RequestContext) {
  const { text } = await ctx.request.json<{ text: string }>()
  return json({ html: render(text), length: text.length })
}
