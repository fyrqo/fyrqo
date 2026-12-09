/** The Worker's other entries: the queue consumer, the cron handler and a Durable Object. */
interface Env {
  KV: { put(key: string, value: string): Promise<void> }
}

/** Records the last job, so /api/jobs can show the round trip. */
export async function queue(
  batch: { messages: { body: unknown; ack(): void }[] },
  env: Env,
): Promise<void> {
  for (const m of batch.messages) {
    await env.KV.put('job:last', JSON.stringify(m.body))
    m.ack()
  }
}

/** Records the cron that fired. */
export async function scheduled(event: { cron: string }, env: Env): Promise<void> {
  await env.KV.put('cron:last', event.cron)
}

/** A counter in Durable Object storage. */
export class Counter {
  constructor(
    private readonly state: {
      storage: {
        get(k: string): Promise<number | undefined>
        put(k: string, v: number): Promise<void>
      }
    },
  ) {}
  async fetch(): Promise<Response> {
    const n = ((await this.state.storage.get('n')) ?? 0) + 1
    await this.state.storage.put('n', n)
    return Response.json({ n })
  }
}
