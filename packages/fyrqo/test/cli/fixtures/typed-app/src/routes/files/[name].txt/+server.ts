import { s } from 'fyrqo/openapi'

export const search = s.object({ line: s.integer().optional() })

export const GET = () => new Response('text')
