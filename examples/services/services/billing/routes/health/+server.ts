import { json } from 'fyrqo/server'

/** GET /health: billing answers. */
export async function GET() {
  return json({ service: 'billing', ok: true })
}
