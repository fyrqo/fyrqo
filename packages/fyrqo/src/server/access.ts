/**
 * Who sees what a folder's layouts show. A layout that keeps something (a loader, a guard, `before` hooks) is drawn only
 * for a request that was let in: by what comes before the layouts (`handle`, the plugins, the app's `before` hooks), and
 * by the checks of that layout and those around it. A route asks before it renders. An error page asks what a page in
 * its folder would be asked, unless the request was. The Rust runtime's is `crates/fyrqo/src/app/access.rs`.
 */
import { firstOf, given, type Maybe, thenOver, unlessFailed, whenHere } from '#config/maybe'
import type { Before, Guard, HookRequestContext, LayoutModule, RouteDef } from '#router'
import { beforeAnswer, HttpError, isAnswer, unlessError } from '#router/answers'
import type { App } from './app-types.ts'
import { watchLocals } from './early-reads.ts'
import { timed } from './observe.ts'
import { type Ruled, within } from './rules.ts'

/** One thing a request is asked: a guard, or a `before` hook, which may also add to `ctx.locals`. */
type Check = { readonly guard: Guard } | { readonly before: Before }

/** What a request is asked on its way to a route, in order. And how far it came. */
export interface Access {
  readonly checks: readonly Check[]
  /** How many were asked. */
  asked: number
  /** How many let the request in: one fewer than `asked` while a check runs, and once one refused or failed. */
  passed: number
  /** What the checks said about each folder (`ctx.route.id`), from the first error page on. */
  said?: Map<string | null, Said>
  /** At an address without a route: what the rules of a page in the folder say before anything is asked for it. */
  enter?: Enter
  /** A rule refused the request, or its time is up: nothing more is asked, and no layout is drawn that keeps something. */
  over?: boolean
}

/** The time there is to ask (none: no limit), or `false`: nothing is asked. */
export type Enter = (folder: Ruled, at: HookRequestContext) => Promise<{ timeout?: number } | false>

/** What checks said, by their functions: whether each let the request in. */
type Said = Map<Guard | Before, boolean>
const functionOf = (check: Check): Guard | Before => ('guard' in check ? check.guard : check.before)

/** What a page or endpoint asks. */
interface Asks {
  readonly guard?: Guard
  readonly before?: readonly Before[]
}

const NONE: readonly Check[] = []

/**
 * What is asked on the way through these layouts to a page or endpoint (`leaf`), from the outside in: the app's `before`
 * hooks, then each layout's guard and its hooks, then those of the leaf. So each finds on `ctx.locals` what the hooks
 * around it put there, and nothing of a folder runs before the guard of that folder.
 */
export function checksOf(
  app: App,
  layouts: readonly LayoutModule[],
  leaf: Asks | undefined,
): readonly Check[] {
  if (!app.hooks?.before && layouts.length === 0 && !leaf?.guard && !leaf?.before) return NONE
  const checks: Check[] = []
  const add = (guard: Guard | undefined, before: readonly Before[] | undefined): void => {
    if (guard) checks.push({ guard })
    if (before) for (const hook of before) checks.push({ before: hook })
  }
  add(undefined, app.hooks?.before)
  for (const l of layouts) add(l.guard, l.before)
  add(leaf?.guard, leaf?.before)
  return checks
}

/** Whether every check let the request in. */
export const admitted = (a: Access): boolean => a.passed === a.checks.length

/** A check as a message in development names it. */
const nameOf = (check: Check): string => {
  const { name } = functionOf(check)
  return 'guard' in check ? 'a `guard`' : `the hook${name ? ` \`${name}\`` : ''}`
}

/**
 * Asks what the route asks, in order: the first check that refuses, or answers itself, ends it. `access` has how far the
 * request comes.
 */
export function ask(
  route: RouteDef,
  ctx: HookRequestContext,
  access: Access,
  dev: boolean,
): Maybe<Response | undefined> {
  const watch = dev && access.checks.length > 0 ? watchLocals(route, ctx) : undefined
  const asking = (): Maybe<Response | undefined> =>
    firstOf(access.checks, (check) => {
      access.asked++
      watch?.next(nameOf(check))
      return whenHere(askOne(check, route, ctx), (answer) => {
        if (!answer) access.passed++
        return answer
      })
    })
  return watch ? thenOver(asking, watch.end) : asking()
}

const askOne = (
  check: Check,
  route: RouteDef,
  ctx: HookRequestContext,
): Maybe<Response | undefined> =>
  'guard' in check
    ? timed(ctx.request, 'guard', () => askGuard(check.guard, route, ctx))
    : timed(ctx.request, 'hooks', () =>
        given(check.before(ctx), (out) => beforeAnswer(out, ctx.locals)),
      )

/** What a guard refuses with: `false` is a 403. An error in place of an answer is thrown. */
function refusalOf(returned: unknown): Response | HttpError | undefined {
  const out: unknown = unlessError(returned)
  if (out === false) return new HttpError(403, 'Forbidden')
  return out instanceof Response ? out : undefined
}

/** An answer counts the same returned or thrown: an error renders the error page. */
function askGuard(
  guard: Guard,
  route: RouteDef,
  ctx: HookRequestContext,
): Maybe<Response | undefined> {
  const refusal = unlessFailed(
    () => given(guard(ctx), refusalOf),
    (e) => {
      if (!isAnswer(e)) throw e
      return e
    },
  )
  return whenHere(refusal, (refused) => {
    if (!refused) return undefined
    ctx.audit('guard.denied', { route: route.id, status: refused.status })
    if (refused instanceof Response) return refused
    throw refused
  })
}

/** Whether a check lets a request in to a folder: its answer is not sent. */
async function letsIn(check: Check, at: HookRequestContext): Promise<boolean> {
  if ('before' in check) return !beforeAnswer(await check.before(at), at.locals)
  const out = unlessError(await check.guard(at))
  return out !== false && !(out instanceof Response)
}

/** Whether a layout has something that is not for everybody. One without any of these is markup. */
const keeps = (l: LayoutModule): boolean =>
  l.loader !== undefined || l.guard !== undefined || !!l.before?.length

/** What the checks of a request said about a folder. About its own route they were asked on the way. */
function saidOf(access: Access, route: string | null, folder: string): Said {
  const own = access.checks.slice(0, access.passed)
  access.said ??= new Map([[route, new Map(own.map((check) => [functionOf(check), true]))]])
  const said: Said = access.said.get(folder) ?? new Map()
  access.said.set(folder, said)
  return said
}

/**
 * Tells whether a request may see an error page in its layouts: when these would let it in to a page in the folder that
 * `at.route.id` names. They are asked as for a page there, and their answer is not sent. A check may go by the folder,
 * so what it said counts for that folder alone, and what its hooks put on `locals` goes when the folder is closed. A
 * check that refused the request itself, or failed, is not asked again. `access`: how far the request came; `undefined`
 * when it was refused before any check, and then nothing is asked. `route`: what the checks on its way were asked for.
 * `failed` hears of a check that throws something else than an answer.
 */
export function admission(
  app: App,
  access: Access | undefined,
  route: string | null,
  failed: (e: unknown) => void,
): (folder: Ruled, at: HookRequestContext) => Promise<boolean> {
  const refused = access?.checks.slice(access.passed, access.asked).map(functionOf)
  return async (folder, at) => {
    if (!folder.layouts.some(keeps)) return true
    if (!access || access.over) return false
    const said = saidOf(access, route, at.route.id)
    const checks = checksOf(app, folder.layouts, undefined)
    // Nothing more is asked for layouts that are closed.
    const closed = (fn: Guard | Before): boolean =>
      !!refused?.includes(fn) || said.get(fn) === false
    if (checks.some((check) => closed(functionOf(check)))) return false
    const open = checks.filter((check) => !said.has(functionOf(check)))
    if (open.length === 0) return true
    let timeout: number | undefined
    if (access.enter) {
      // Until they let it pass: rules that fail (the store of the limits is down) let nobody in.
      access.over = true
      const rules = await access.enter(folder, at).catch(failed)
      if (!rules) return false
      access.over = false
      timeout = rules.timeout
    }
    const asking = async (): Promise<boolean> => {
      for (const check of open) {
        const passed = await letsIn(check, at).catch((e) => {
          if (!isAnswer(e)) failed(e)
          return false
        })
        said.set(functionOf(check), passed)
        if (!passed || access.over) return false
      }
      return true
    }
    const locals = { ...at.locals }
    const letIn = await (timeout === undefined
      ? asking()
      : within(asking(), timeout, () => {
          access.over = true
          return false
        }))
    if (!letIn) {
      for (const key of Object.keys(at.locals)) Reflect.deleteProperty(at.locals, key)
      Object.assign(at.locals, locals)
    }
    return letIn
  }
}
