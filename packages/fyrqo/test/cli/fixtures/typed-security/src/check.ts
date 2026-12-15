/** Type assertions over the generated `security.d.ts`; `security-types.test.ts` runs tsc on this app. */
import { route, type SecurityName } from 'fyrqo/openapi'

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
type Expect<T extends true> = T

export type Checks = [
  // The names of `api.security`, once `fyrqo sync` has written them.
  Expect<Equal<SecurityName, 'apiKey' | 'bearer'>>,
]

export const GET = route({ security: ['bearer', 'apiKey'] }, () => new Response())
export const PUT = route({ security: [] }, () => new Response())
// @ts-expect-error: `api.security` declares no scheme of that name
export const POST = route({ security: ['oauth'] }, () => new Response())
