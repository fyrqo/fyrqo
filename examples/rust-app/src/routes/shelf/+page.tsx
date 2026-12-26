import type { HeadData, PageProps } from 'fyrqo'
import type { RequestContext } from 'fyrqo/server'
import { books } from '../../lib/shelf.ts'

export const head: HeadData = { title: 'Shelf' }

export const loader = async () => ({ books })

export async function action(ctx: RequestContext) {
  const form = await ctx.request.formData()
  const book = books.find((one) => String(one.id) === form.get('id'))
  if (book) book.read = true
  return { found: book !== undefined }
}

export default function Shelf({ data }: PageProps<'/shelf'>) {
  return (
    <main>
      <h1>Shelf</h1>
      <ul>
        {data.books.map((book) => (
          <li>
            {book.title}
            {book.read ? ' (read)' : ''}
          </li>
        ))}
      </ul>
    </main>
  )
}
