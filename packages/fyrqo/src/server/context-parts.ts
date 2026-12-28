/** What a request's context is made of, and what the framework itself reads of it. */
import { readLate } from '#config/read-late'
import type { Jobs } from '#jobs'
import { type Cookies, hostPlatform, type Session } from '#router'
import type { HookContext } from './app-types.ts'

/** What a context is made of. The functions are asked when the app reads the field. */
export interface ContextParts {
  readonly request: Request
  /** Asked when the app reads it, and set when the app sets it. */
  url: URL
  path: () => string
  platform: unknown
  /** The same for the app: made when it reads it, and set when it sets it. */
  shownPlatform: unknown
  /** What stands for it now, without making one for the app. A host whose platform is a plain object has none. */
  readonly platformNow?: unknown
  locals: HookContext['locals']
  audit: HookContext['audit']
  defer: HookContext['defer']
  /** Where `ctx.setHeader` writes. */
  headers: Pick<Headers, 'append' | 'set'>
  locale: string
  cookies: () => Cookies
  /** None in an app without sessions, and without jobs: its contexts all have the same. */
  session?: (() => Session) | undefined
  requestId: () => string
  jobs?: (() => Jobs) | undefined
}

type Late = Pick<HookContext, 'url' | 'path' | 'platform' | 'cookies' | 'requestId'>
/** Made when used: routing goes by the path alone. */
export const withLate = readLate<ContextParts, Late>(
  {
    url: (of) => of.url,
    path: (of) => of.path(),
    // Whatever the host passed (or nothing); its shape is the generated `Platform`.
    platform: (of) => hostPlatform(of.shownPlatform),
    cookies: (of) => of.cookies(),
    requestId: (of) => of.requestId(),
  },
  {
    url(of, url) {
      of.url = url
    },
    platform(of, platform) {
      of.shownPlatform = platform
    },
  },
)

/**
 * `ctx.platform` for the framework itself, which reads a field or two of it: for an app the host's is made a plain
 * object of all its fields, and to ask for that takes as long as a small answer. `scripts/platform-reads.test.ts` finds
 * code that asks.
 */
export const platformOf = (ctx: { readonly platform?: unknown }): unknown =>
  withLate.from(ctx)?.platformNow ?? ctx.platform
