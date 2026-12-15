import { json } from 'fyrqo/server'

/** GET /internal/stats: left out of the search deployment (`routes.exclude` in fyrqo.config.ts). */
export async function GET() {
  return json({ internal: true })
}
