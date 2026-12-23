/**
 * Who sees what a folder's layouts show. A layout that keeps something (a loader, a guard, `before` hooks) is drawn only
 * for a request that was let in: by what comes before the layouts (`handle`, the plugins, the app's `before` hooks), and
 * by the checks of that layout and those around it. A route asks before it renders. An error page asks what a page in
 * its folder would be asked, unless the request was. The Rust runtime's is `crates/fyrqo/src/app/access.rs`.
 */
import type { Before, Guard, HookRequestContext, LayoutModule } from '#router'
import { beforeAnswer, isAnswer, unlessError } from '#router/answers'
import type { App } from './app-types.ts'
import { type Ruled, within } from './rules.ts'

type Check = Guard | Before

/** What a request is asked on its way to a route, in order: the guards, then the `before` hooks. And how far it came. */
export interface Access {
  readonly guards: readonly Guard[]
  readonly before: readonly Before[]
  /** How many were asked. */
  asked: number
  /** How many let the request in: one fewer than `asked` while a check runs, and once one refused or failed. */
  passed: number
  /** What the checks said about each folder (`ctx.route.id`), from the first error page on. */
  said?: Map<string | null, Map<Check, boolean>>
  /** At an address without a route: what the rules of a page in the folder say before anything is asked for it. */
  enter?: Enter
  /** A rule refused the request, or its time is up: nothing more is asked, and no layout is drawn that keeps something. */
  over?: boolean
}

/** The time there is to ask (none: no limit), or `false`: nothing is asked. */
export type Enter = (folder: Ruled, at: HookRequestContext) => Promise<{ timeout?: number } | false>

/** Whether every check let the request in. */
export const admitted = (a: Access): boolean => a.passed === a.guards.length + a.before.length

/** Runs a route's `before` hooks as `runBefore` does, and notes how far the request comes. */
export async function runHooks(
  access: Access,
  ctx: HookRequestContext,
): Promise<Response | undefined> {
  for (const hook of access.before) {
    access.asked++
    const answer = beforeAnswer(await hook(ctx), ctx.locals)
    if (answer) return answer
    access.passed++
  }
  return undefined
}

/** Whether a layout has something that is not for everybody. One without any of these is markup. */
const keeps = (l: LayoutModule): boolean =>
  l.loader !== undefined || l.guard !== undefined || !!l.before?.length

/** What the checks of a request said about a folder. About its own route they were asked on the way. */
function saidOf(access: Access, route: string | null, folder: string): Map<Check, boolean> {
  const own = [...access.guards, ...access.before].slice(0, access.passed)
  access.said ??= new Map([[route, new Map(own.map((check) => [check, true]))]])
  const said = access.said.get(folder) ?? new Map<Check, boolean>()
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
  const refused = access && [...access.guards, ...access.before].slice(access.passed, access.asked)
  return async (folder, at) => {
    if (!folder.layouts.some(keeps)) return true
    if (!access || access.over) return false
    const said = saidOf(access, route, at.route.id)
    const asks = [
      ...folder.layouts
        .flatMap((l) => l.guard ?? [])
        .map((guard) => ({
          check: guard,
          ask: async (): Promise<boolean> => {
            const out = unlessError(await guard(at))
            return out !== false && !(out instanceof Response)
          },
        })),
      ...[...(app.hooks?.before ?? []), ...folder.layouts.flatMap((l) => l.before ?? [])].map(
        (hook) => ({
          check: hook,
          ask: async (): Promise<boolean> => !beforeAnswer(await hook(at), at.locals),
        }),
      ),
    ]
    // Nothing more is asked for layouts that are closed.
    if (asks.some(({ check }) => refused?.includes(check) || said.get(check) === false))
      return false
    const open = asks.filter(({ check }) => !said.has(check))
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
      for (const { check, ask } of open) {
        const passed = await ask().catch((e) => {
          if (!isAnswer(e)) failed(e)
          return false
        })
        said.set(check, passed)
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
