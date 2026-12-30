/**
 * `bindings` of the config (RFC 0051): objects of packages or of the app in `ctx.platform.env`, and in the `env` that
 * hooks and jobs get. Only the entry of an app that names some imports this file.
 */
import { answersAtOnce } from '#config/at-once'
import { isRecord } from '#config/guards'
import type { Maybe } from '#config/maybe'
import type { Handler } from './app-types.ts'
import { platformEnv } from './platform.ts'

type Env = Record<string, unknown>

/** The app's handler, whose requests, hooks and jobs have `bindings` in their `env`. */
export function withBindings(respond: Handler, bindings: Readonly<Env>): Handler {
  const names = Object.keys(bindings)
  const made = new WeakMap<Env, Env>()
  /** `env` with the bindings: one object for each of the host's, since a host passes the same one again and again. */
  const joined = (env: Env = {}): Env => {
    // Fyrqo's own servers have them in theirs.
    if (names.every((name) => env[name] === bindings[name])) return env
    const known = made.get(env) ?? { ...env, ...bindings }
    made.set(env, known)
    return known
  }
  const bound = (platform: unknown): unknown => {
    const env = platformEnv(platform)
    const all = joined(env)
    return all === env ? platform : { ...(isRecord(platform) ? platform : {}), env: all }
  }
  const now = answersAtOnce.get(respond) ?? respond
  const respondNow = (request: Request, platform: unknown): Maybe<Response> =>
    now(request, bound(platform))
  const wrapped: Handler = Object.assign(
    async (request: Request, platform?: unknown) => respondNow(request, platform),
    // What the handler carries stays on it.
    respond,
  )
  answersAtOnce.set(wrapped, respondNow)
  const { init, ready, start, jobs } = respond
  if (init) wrapped.init = (env) => init(joined(env))
  if (ready) wrapped.ready = (env) => ready(joined(env))
  if (start) wrapped.start = (env) => start(joined(env))
  if (jobs)
    wrapped.jobs = {
      ...jobs,
      start: (platform) => jobs.start(bound(platform)),
      scheduled: (time, platform, own) => jobs.scheduled(time, bound(platform), own),
      consume: (batch, platform) => jobs.consume(batch, bound(platform)),
      cron: (request, platform, env) => jobs.cron(request, bound(platform), env),
    }
  wrapped.bindings = bindings
  return wrapped
}
