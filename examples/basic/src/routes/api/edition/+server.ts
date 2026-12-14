import { json } from 'fyrqo/server'

/** One answer for everyone, kept for a minute; `revalidateTag('edition')` drops it at once. */
export const revalidate = { after: 60, tags: ['edition'] }

let edition = 0

export function GET() {
  edition++
  return json({ edition })
}
