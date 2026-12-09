import { json, type RequestContext } from 'fyrqo/server'

interface Bound {
  env: {
    KV: { get(key: string): Promise<string | null> }
    JOBS: { send(body: unknown): Promise<void> }
  }
}

/** What the queue consumer and the cron handler in src/worker.ts recorded. */
export async function GET(ctx: RequestContext) {
  const job = await (ctx.platform as unknown as Bound).env.KV.get('job:last')
  const cron = await (ctx.platform as unknown as Bound).env.KV.get('cron:last')
  return json({ job, cron })
}

/** Sends a job to the queue (the consumer in src/worker.ts records it). */
export async function POST(ctx: RequestContext) {
  const body = await ctx.request.json()
  await (ctx.platform as unknown as Bound).env.JOBS.send(body)
  return json({ sent: true }, { status: 202 })
}
