import { type EndpointHandler, error, json } from 'fyrqo/server'

/** Asks another server, which takes some milliseconds, and answers with what it said. */
export const GET: EndpointHandler = async (ctx) => {
  const url = ctx.platform.env.UPSTREAM_URL
  if (!url) throw error(500, 'UPSTREAM_URL is not set')
  const answer = await fetch(url)
  return json(await answer.json())
}
