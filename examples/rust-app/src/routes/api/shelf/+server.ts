import { json, type RequestContext } from 'fyrqo/server'
import { asked, books, put } from '../../../lib/shelf.ts'

const note = (method: string): number => asked.push(method)

async function remember(ctx: RequestContext) {
  note(ctx.request.method)
}

export const before = [remember]

/** GET /api/shelf: what the page's action and this POST have changed, and a list of this request alone. */
export async function GET() {
  const mine = [{ id: 1, title: 'Emma', read: true }]
  put(mine, 'Persuasion')
  return json({ asked, books, mine, unread: books.filter((book) => !book.read).length })
}

export async function POST(ctx: RequestContext) {
  const { title }: { title: string } = await ctx.request.json()
  const count = put(books, title)
  return json({ count }, { status: 201 })
}
