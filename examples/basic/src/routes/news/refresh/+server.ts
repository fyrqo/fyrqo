import { json, revalidatePath } from 'fyrqo/server'

/** On-demand regeneration: call after publishing. */
export async function POST() {
  await revalidatePath('/news')
  return json({ revalidated: '/news' })
}
