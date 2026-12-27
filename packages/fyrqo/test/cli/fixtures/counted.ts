/**
 * For `bun --preload`: counts what a built server does for its requests. A build has some modules twice, in the app and
 * around it, so what the sources do says nothing of it. Written on exit.
 */
import { AT_ONCE_KEY } from '../../../src/config/keys-server.ts'
import type { Maybe } from '../../../src/config/maybe.ts'

type Answers = (request: Request, platform: unknown) => Maybe<Response>
/** Answers the server got at once, those it waited for, addresses it asked Bun for, and times its thread slept. */
const seen = { atOnce: 0, later: 0, addresses: 0, sleeps: 0 }

class Handlers extends WeakMap<object, Answers> {
  override set(handler: object, answers: Answers): this {
    return super.set(handler, (request, platform) => {
      const answered = answers(request, platform)
      seen[answered instanceof Promise ? 'later' : 'atOnce']++
      return answered
    })
  }
}
Object.defineProperty(globalThis, AT_ONCE_KEY, { value: new Handlers() })

const { serve } = Bun
Bun.serve = new Proxy(serve, {
  apply(target, self, [options]: [{ fetch: (request: Request, server: object) => unknown }]) {
    const { fetch } = options
    let last: Request | undefined
    const counted = (request: Request, server: Bun.Server<unknown>) => {
      last = request
      return fetch(request, {
        requestIP: (of: Request) => {
          // The looks at answers that still go out ask for older requests.
          if (of === last) seen.addresses++
          return server.requestIP(of)
        },
        timeout: (of: Request, seconds: number) => server.timeout(of, seconds),
        upgrade: (of: Request, more: { data: unknown }) => server.upgrade(of, more),
      })
    }
    return Reflect.apply(target, self, [{ ...options, fetch: counted }])
  },
})

const { wait } = Atomics
Atomics.wait = new Proxy(wait, {
  apply(target, self, args) {
    seen.sleeps++
    return Reflect.apply(target, self, args)
  },
})
process.on('exit', () => console.log(`seen ${JSON.stringify(seen)}`))
