import type { RequestContext } from 'fyrqo'
import { error } from 'fyrqo/server'

export function loader(ctx: RequestContext): never {
  ctx.setHeader('set-cookie', 'seen=1; Path=/')
  throw error(403, 'Members only')
}

export default function Private() {
  return <p>unreachable</p>
}
