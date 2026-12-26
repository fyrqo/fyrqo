import dayjs from 'dayjs'
import { error, json, notFound, type RequestContext } from 'fyrqo/server'
import { lexer, marked, parser } from 'marked'
import { render, titleOf, weekOf } from '../../../lib/notes.ts'

const LINES = ['*one*', 'two & three', '', '`ünï` 🎉']

/** Holds an object of a package, so all of it stays. It returns an answer in place of a value. */
async function lineOr404(index: string) {
  const line = LINES[Number(index)]
  if (line === undefined) return notFound(`no line ${index}`)
  const tokens = lexer(line)
  return parser(tokens)
}

/** One line of a list, or an error the client sees. */
function lineAt(index: string): string {
  if (!/^\d$/.test(index)) throw error(400, 'which line?')
  const line = LINES[Number(index)]
  if (line === undefined) throw error(404, 'no such line')
  return render(line)
}

/** GET /api/javascript?date=…&line=…: npm packages on the Rust runtime (docs/guide/rust-backend.md). */
export async function GET(ctx: RequestContext) {
  const date = ctx.url.searchParams.get('date') ?? '2026-01-31'
  const line = ctx.url.searchParams.get('line')
  if (line !== null) return json({ html: lineAt(line) })
  const other = ctx.url.searchParams.get('or')
  if (other !== null) {
    const html = await lineOr404(other)
    if (typeof html !== 'string') throw html
    return json({ html })
  }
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
  const { text }: { text: string } = await ctx.request.json()
  return json({ html: render(text), length: text.length })
}
