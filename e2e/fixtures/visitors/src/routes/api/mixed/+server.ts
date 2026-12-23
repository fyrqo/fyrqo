import { json, type RequestContext, sleep } from 'fyrqo/server'

let notes: string[] = []

/**
 * The mistake the test looks for: what visitors sent, in a variable of the module. After a wait the last note is
 * somebody else's, and none ever leaves the memory.
 */
export async function POST(ctx: RequestContext) {
  const note = await ctx.request.text()
  notes = [...notes, note]
  await sleep(5)
  return json({ last: notes[notes.length - 1] })
}
