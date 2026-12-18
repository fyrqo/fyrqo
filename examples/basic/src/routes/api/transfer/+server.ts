import { paginate, route, s } from 'fyrqo/openapi'

/** An opaque cursor in the response body and the Link header. */
export const GET = route(
  {
    query: s.object({ cursor: s.string().optional() }),
    responses: { 200: s.page(s.string()) },
  },
  (_ctx, { query }) =>
    query.cursor === undefined
      ? paginate({ items: ['one'], cursor: 'second + page', limit: 1 })
      : paginate({ items: ['two'], cursor: null, limit: 1 }),
)
