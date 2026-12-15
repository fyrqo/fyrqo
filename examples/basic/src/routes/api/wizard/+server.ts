import { error, json, type RequestContext } from 'fyrqo/server'
import { useStore } from 'fyrqo/store'
import { wizardStore } from '../../../stores/wizard.ts'

/** Where the visitor is in the flow: the session's copy of the store, or its first step. */
export function GET() {
  const wizard = useStore(wizardStore)
  return json(wizard.$snapshot())
}

/** One more answer: the store changed, so it is saved into the session with the response. */
export async function POST(ctx: RequestContext) {
  let body: { answer?: unknown }
  try {
    body = await ctx.request.json()
  } catch {
    throw error(400, 'Send JSON: { "answer": "..." }')
  }
  if (typeof body.answer !== 'string') throw error(400, '`answer` is required')
  const wizard = useStore(wizardStore)
  wizard.answer(body.answer)
  return json({ step: wizard.step.value, answers: wizard.answers.value })
}
