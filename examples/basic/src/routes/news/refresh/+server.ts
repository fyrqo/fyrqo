import { json, revalidatePath } from 'fyrqo/server'

/** On-demand regeneration: call after publishing. Open to everybody in this demo: an app adds a `guard`. */
export async function POST() {
  await revalidatePath('/news')
  return json({ revalidated: '/news' })
}
