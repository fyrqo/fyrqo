import type { After } from 'fyrqo/server'

/** Who asked for what, as a line of the log. */
export const audit: After = ({ ctx, response }) => {
  console.log(JSON.stringify({ route: ctx.route.id, status: response.status }))
}
