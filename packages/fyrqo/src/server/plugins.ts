/**
 * Plugins (RFC 0031 §1): a value the app lists in `plugins` (`fyrqo.config.ts`), made with `definePlugin()`. A plugin
 * can add `before` and `after` hooks, typed values on `ctx` (`derive`), a key in `rules`, routes, `onStart` and
 * `onStop`, build steps and config checks. Fyrqo's own plugins use the same API as anyone else's.
 *
 * Order: `derive` and `before` run in the array's order, `after` in reverse, the way middleware nests. The guards,
 * the app's `src/hooks.ts`, its layouts, routes and methods run inside the plugins. The plugins enter after what
 * refuses a request on its headers alone (the 429, the 401, the CSRF 403, the 413), so a refused request runs nothing
 * of theirs. Nothing of a plugin runs unless the app lists it, and an app without plugins runs none of this.
 */

import { answersAtOnce } from '#config/at-once'
import type { Maybe } from '#config/maybe'
import { describeIssues, type StandardSchemaV1 } from '#config/standard-schema'
import type {
  BeforeResult,
  ContextStores,
  EndpointModule,
  HookRequestContext,
  PluginContext,
  PluginTypes,
  RequestContext,
  RouteDef,
} from '#router'
import { routed, runBefore } from '#router'
import { dataOf, unlessError } from '#router/answers'
import { RULE_KEYS } from '#router/rules'
import type { RouteRules } from '#spec'
import { BUILTIN_PLUGINS, isBuiltinName } from './builtins.ts'
import { goneResponse } from './disconnect.ts'
import type { App, Handler } from './handler.ts'
import { envOf } from './request-context.ts'
import { Starting } from './starting.ts'

/** A Standard Schema (`s.object(…)`, Zod, Valibot…): the shape of a plugin's key in `rules`. */
export type RuleSchema = StandardSchemaV1

/** What a rule schema parses to: `s.object` says it with `~output`, any Standard Schema with its `types`. */
export type RuleOf<S> = [S] extends [undefined]
  ? undefined
  : S extends { readonly '~output': infer O }
    ? O
    : S extends { readonly '~standard': { readonly types?: infer T } }
      ? NonNullable<T> extends { readonly output: infer O }
        ? O
        : unknown
      : unknown

/** The app as `onStart` and `onStop` see it: the host's environment and the app's stores. */
export interface RunningApp extends ContextStores {
  /** The host's environment bindings (`process.env` on a server, a Worker's `env`). */
  readonly env: Readonly<Record<string, unknown>>
}

/** A plugin's route handler; any handler of a wider context fits. */
export type PluginHandler<C> = {
  // A method, so a plugin's handlers (with its own `derive` on `ctx`) fit the list's.
  handle(ctx: C): Response | Promise<Response>
}['handle']

/** A plugin's route: one handler (`GET` and `HEAD`), or handlers by method. */
export type PluginRoute<C> =
  | PluginHandler<C>
  | Partial<Record<'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS', PluginHandler<C>>>

/** What a plugin's build step is told. */
export interface PluginBuildInfo {
  /** The app's root folder. */
  root: string
  /** The runtime this build is for. */
  runtime: 'ts' | 'rust'
  /** `fyrqo dev`'s builds. */
  dev: boolean
}

/** A plugin's build steps (`fyrqo build`, and `fyrqo dev`'s builds). */
export interface PluginBuild {
  /**
   * Files to write into the client output, by path under it (`'.well-known/tenant.json'`): served as static files
   * on both runtimes.
   */
  files?: (
    info: PluginBuildInfo,
  ) => Record<string, string | Uint8Array> | Promise<Record<string, string | Uint8Array>>
}

/**
 * A plugin's Rust half, for the Rust runtime: a `#[fyrqo::plugin]` function by path (`'my_crate::tenant'`) in a crate
 * the build links, and the options it is made with (JSON). A Rust build stops when only the TypeScript half has a
 * `before`.
 */
export interface PluginRust {
  plugin: string
  options?: unknown
}

/** What a `before` hook of a plugin returns: nothing, a `Response` or `error()` to answer with, or `{ locals }`. */
// biome-ignore lint/suspicious/noConfusingVoidType: a hook that returns nothing goes on.
type PluginBeforeResult = BeforeResult | void | Promise<BeforeResult | void>
// biome-ignore lint/suspicious/noConfusingVoidType: a hook that returns nothing keeps the response.
type PluginAfterResult = Response | undefined | void | Promise<Response | undefined | void>
/** Messages a plugin's `validate` returns: printed as warnings, naming the plugin. */
// biome-ignore lint/suspicious/noConfusingVoidType: a check that finds nothing returns nothing.
type Findings = string | readonly string[] | undefined | void

/** What `definePlugin()` takes. */
export interface PluginSpec<N extends string, D extends object, S> {
  /**
   * The plugin's name: its key in `rules`, and how messages name it. Letters, digits and `_`, and not a built-in rule
   * key (`cache`, `rateLimit`, …).
   */
  name: N
  /** The schema of its key in `rules` (`s.object({ required: s.boolean() })`): typed and checked at every level. */
  rules?: S
  /** Values put on `ctx` for everything inside the plugin (`ctx.tenant`), typed. Runs before its `before`. */
  derive?: (ctx: PluginContext) => D | Promise<D>
  /**
   * Runs after routing, before what is inside it: the effective value of its rule for this request is `rule`
   * (`undefined` when no level sets it). Returns nothing to go on, a `Response` or `error()` to answer, or
   * `{ locals }`.
   */
  before?: (ctx: PluginContext & D, rule: RuleOf<S> | undefined) => PluginBeforeResult
  /** Runs on the response, plugins last first: may return another. */
  after?: (input: {
    ctx: PluginContext & D
    response: Response
    rule: RuleOf<S> | undefined
  }) => PluginAfterResult
  /** Routes the plugin serves, by URL pattern (`'/_tenant/[id]'`): one handler (`GET`), or handlers by method. */
  routes?: Readonly<Record<string, PluginRoute<PluginContext & D>>>
  /** Runs before the server accepts connections, in the list's order; a throw stops the start. */
  onStart?: (app: RunningApp) => unknown
  /** Runs after the server stops accepting, in reverse order, within `server.shutdown.timeout`. */
  onStop?: (app: RunningApp) => unknown
  /** Build steps: files to emit. */
  build?: PluginBuild
  /**
   * Checks the config as written (`fyrqo.config.ts`) when it is read: returned messages are warnings; a throw stops
   * the build or the dev server with its message.
   */
  validate?: (config: Readonly<Record<string, unknown>>) => Findings
  /**
   * Its Rust half, with the same hooks. Without one, the Rust server runs without the plugin: a Rust build warns, and
   * stops when the plugin has a `before`. `false` says that this is meant.
   */
  rust?: PluginRust | false
}

/** A plugin: what `definePlugin()` returns, and what `plugins` lists. */
export interface Plugin<N extends string = string, D = unknown, R = unknown>
  extends PluginTypes<N, D, R> {
  readonly name: N
  readonly rules?: RuleSchema | undefined
  // Methods, not properties: a plugin with its own types fits a list of any plugins.
  derive?(ctx: PluginContext): D | Promise<D>
  before?(ctx: PluginContext & D, rule: R | undefined): PluginBeforeResult
  after?(input: {
    ctx: PluginContext & D
    response: Response
    rule: R | undefined
  }): PluginAfterResult
  readonly routes?: Readonly<Record<string, PluginRoute<PluginContext & D>>> | undefined
  onStart?(app: RunningApp): unknown
  onStop?(app: RunningApp): unknown
  readonly build?: PluginBuild | undefined
  validate?(config: Readonly<Record<string, unknown>>): Findings
  readonly rust?: PluginRust | false | undefined
}

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
const HOOKS = ['derive', 'before', 'after', 'onStart', 'onStop', 'validate'] as const

/**
 * Makes a plugin: `export const tenant = definePlugin({ name: 'tenant', derive, before, … })`. A factory that takes
 * options and returns one types them: `export const tenant = (o: TenantOptions) => definePlugin({ … })`.
 */
export function definePlugin<
  const N extends string,
  D extends object = Record<never, never>,
  S extends RuleSchema | undefined = undefined,
>(spec: PluginSpec<N, D, S>): Plugin<N, D, RuleOf<S>> {
  if (typeof spec.name !== 'string' || !NAME.test(spec.name))
    throw new TypeError(
      `definePlugin(): \`name\` is the plugin's key in \`rules\`: letters, digits and \`_\` (got ${JSON.stringify(spec.name)})`,
    )
  if (RULE_KEYS.some((k) => k === spec.name))
    throw new TypeError(
      `definePlugin(): \`${spec.name}\` is a built-in key of \`rules\` (${RULE_KEYS.join(', ')}): name the plugin otherwise`,
    )
  if (isBuiltinName(spec.name))
    throw new TypeError(
      `definePlugin(): \`${spec.name}\` is a built-in plugin's name (${BUILTIN_PLUGINS.join(', ')}, from fyrqo/plugins): name the plugin otherwise`,
    )
  for (const hook of HOOKS)
    if (spec[hook] !== undefined && typeof spec[hook] !== 'function')
      throw new TypeError(`plugin ${spec.name}: \`${hook}\` is a function`)
  for (const path of Object.keys(spec.routes ?? {}))
    if (!path.startsWith('/'))
      throw new TypeError(`plugin ${spec.name}: route \`${path}\` must start with \`/\``)
  if (spec.rust && !/^[A-Za-z_]\w*(::[A-Za-z_]\w*)+$/.test(spec.rust.plugin))
    throw new TypeError(
      `plugin ${spec.name}: \`rust.plugin\` names a #[fyrqo::plugin] function by path (\`my_crate::${spec.name}\`)`,
    )
  return spec
}

/** One plugin entered for a request: whose `after` runs, with its rule. */
export interface EnteredPlugin {
  plugin: Plugin
  rule: unknown
}

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** A plugin's rule, checked against its schema: the parsed value (defaults applied), or why it is wrong. */
async function checkedRule(plugin: Plugin, value: unknown, where: string): Promise<unknown> {
  if (value === undefined || value === null || !plugin.rules) return value
  const result = await plugin.rules['~standard'].validate(value)
  if (result.issues === undefined) return result.value
  throw new Error(
    `plugin ${plugin.name}: \`rules.${plugin.name}\` of ${where}: ${describeIssues(result.issues)}`,
  )
}

/** A plugin's rules, each checked once: a level's value is the same object on every request it covers. */
function checker(plugin: Plugin): (value: unknown, where: string) => Promise<unknown> {
  const done = new WeakMap<object, Promise<unknown>>()
  return (value, where) => {
    if (typeof value !== 'object' || value === null) return checkedRule(plugin, value, where)
    let found = done.get(value)
    if (!found) {
      found = checkedRule(plugin, value, where)
      done.set(value, found)
    }
    return found
  }
}

/**
 * Adds what a plugin's `derive` returned to `ctx`. An answer or an error in its place is thrown; a key `ctx` already
 * has is refused, never overwritten.
 */
function addDerived(ctx: object, name: string, returned: unknown): void {
  const out = dataOf(unlessError(returned))
  if (out === undefined) return
  if (!isRecord(out)) throw new TypeError(`plugin ${name}: \`derive\` returns an object of values`)
  for (const key of Object.keys(out))
    if (key in ctx)
      throw new TypeError(
        `plugin ${name}: \`derive\` returned \`${key}\`, which \`ctx\` already has`,
      )
  Object.assign(ctx, out)
}

/** The plugins of an app, ready to run around its routes. */
export interface PluginHost {
  /** The plugins, in the config's order. */
  plugins: readonly Plugin[]
  /** The plugins' routes, as routes of the app. */
  routes: RouteDef[]
  /**
   * Runs each plugin's `derive` and `before` for a routed request, in order, just before the app's hooks and the
   * guards. `rules`: the request's route rules (the config's path rules, the layouts, the route, the method), whose
   * plugin keys are the plugins' rules. The answer of a `before` that answered, else `undefined`.
   */
  enter(ctx: HookRequestContext, rules: RouteRules): Promise<Response | undefined>
  /** Adds each plugin's `derive` values to a context its hooks don't run for: the render `revalidate` shares. */
  derive(ctx: HookRequestContext): Promise<void>
  /** Whether a plugin's `before` runs for a route with these rules, which may refuse a request. */
  guards(rules: RouteRules): boolean
  /**
   * Runs the `after` hooks of the plugins that entered this request, last first, on its answer. A throw goes through
   * `thrown`, as a thrown error does: the error page.
   */
  leave(
    ctx: HookRequestContext,
    response: Response,
    thrown: (e: unknown) => Promise<Response>,
  ): Promise<Response>
}

/**
 * The list is code, and the server runs it in its own environment (RFC 0031 §1): `built` are the plugins it gave in the
 * build. With others the server would let through what the build's refuse, so it doesn't start.
 */
function assertBuilt(plugins: readonly Plugin[], built: readonly string[]): void {
  const names = plugins.map((p) => p.name)
  if (names.length === built.length && names.every((name, i) => name === built[i])) return
  const missing = built.filter((name) => !names.includes(name))
  const added = names.filter((name) => !built.includes(name))
  const what = [
    ...(missing.length > 0 ? [`without ${missing.join(', ')}`] : []),
    ...(added.length > 0 ? [`with ${added.join(', ')}, which the build did not have`] : []),
  ]
  throw new Error(
    `[fyrqo] \`plugins\` in fyrqo.config.ts gives another list here than in the build: ${what.join(' and ') || `in the order ${names.join(', ')}`}. The list runs again when the server starts. Set the environment variables it reads as they were for the build, or build again with these.`,
  )
}

/**
 * Runs the plugins of an app; `undefined` for none, so an app without plugins runs nothing of them. `built`: the names
 * the build found in the list.
 */
export function pluginHost(
  listed: readonly Plugin[] | undefined,
  appRoutes: readonly RouteDef[],
  built?: readonly string[],
): PluginHost | undefined {
  // The built-in plugins (`fyrqo/plugins`) run at their own places in the request, as the handler's code: a value
  // with a built-in's name never runs hooks here.
  const plugins = listed?.filter((p) => !isBuiltinName(p.name)) ?? []
  if (built) assertBuilt(plugins, built)
  if (!plugins.length) return undefined
  const seen = new Set<string>()
  for (const p of plugins) {
    if (seen.has(p.name)) throw new Error(`plugin ${p.name} is listed twice in \`plugins\``)
    seen.add(p.name)
  }
  const routes = pluginRoutes(plugins, appRoutes)
  const checks = plugins.map(checker)
  // The plugins each request entered, with their rules: whose `after` runs.
  const entered = new WeakMap<object, EnteredPlugin[]>()
  return {
    plugins,
    routes,
    async enter(ctx, rules) {
      const mine: EnteredPlugin[] = []
      entered.set(ctx, mine)
      for (const [i, plugin] of plugins.entries()) {
        if (plugin.derive) addDerived(ctx, plugin.name, await plugin.derive(ctx))
        const where = rules.from?.[plugin.name] ?? ctx.route.id ?? ''
        const rule = await checks[i]?.(rules.plugins?.[plugin.name], where)
        // `null` turns the plugin's hooks off here; what `derive` adds is still there, as typed.
        if (rule === null) continue
        if (plugin.after) mine.push({ plugin, rule })
        const before = plugin.before
        if (before) {
          // As a hook: what it returns (a response, `{ locals }` or nothing) means what a hook's does.
          const answer = await runBefore([(c) => before.call(plugin, c, rule)], ctx)
          if (answer) return answer
        }
      }
      return undefined
    },
    async derive(ctx) {
      for (const plugin of plugins)
        if (plugin.derive) addDerived(ctx, plugin.name, await plugin.derive(ctx))
    },
    guards: (rules) =>
      plugins.some((p) => p.before !== undefined && rules.plugins?.[p.name] !== null),
    async leave(ctx, response, thrown) {
      const mine = entered.get(ctx) ?? []
      let current = response
      try {
        for (let i = mine.length - 1; i >= 0; i--) {
          const e = mine[i]
          const out = unlessError(await e?.plugin.after?.({ ctx, response: current, rule: e.rule }))
          if (out instanceof Response) current = out
        }
      } catch (e) {
        return thrown(e)
      }
      return current
    },
  }
}

/** The plugins' routes as routes of the app; a URL an app route or another plugin already has is refused. */
function pluginRoutes(plugins: readonly Plugin[], appRoutes: readonly RouteDef[]): RouteDef[] {
  const taken = new Map<string, string>(appRoutes.map((r) => [r.pattern, `src/routes/${r.id}`]))
  const out: RouteDef[] = []
  for (const p of plugins)
    for (const [pattern, route] of Object.entries(p.routes ?? {})) {
      const owner = taken.get(pattern)
      if (owner) throw new Error(`plugin ${p.name}: route ${pattern} is ${owner}'s already`)
      taken.set(pattern, `plugin ${p.name}`)
      const endpoint: EndpointModule = {}
      for (const [method, handler] of typeof route === 'function'
        ? [['GET', route] as const]
        : Object.entries(route))
        if (handler && isMethod(method))
          endpoint[method] = (ctx: RequestContext) => handler(routed(ctx))
      out.push({
        id: `${p.name}:${pattern}`,
        pattern: pluginPattern(pattern),
        layouts: [],
        endpoint,
      })
    }
  return out
}

/**
 * A plugin route's pattern as one of the app's: the route types come from `src/routes`, and a plugin's routes are
 * served the same way without being in them (`ctx.route.id` in one is its own pattern).
 */
function pluginPattern(pattern: string): RouteDef['pattern']
function pluginPattern(pattern: string): string {
  return pattern
}

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const
const isMethod = (m: string): m is (typeof METHODS)[number] => METHODS.some((x) => x === m)

/** What starts and stops with the server: the plugins in order, then `src/hooks.ts`. */
export interface Lifecycle {
  /** A plugin's name, for messages; none for `src/hooks.ts`. */
  name?: string
  onStart?(app: RunningApp): unknown
  onStop?(app: RunningApp): unknown
}

/** `start` and `stop` of the app's lifecycle; `undefined` when nothing has `onStart` or `onStop`. */
export function lifecycle(
  parts: readonly Lifecycle[],
): { start(app: RunningApp): Promise<void>; stop(app: RunningApp): Promise<void> } | undefined {
  if (!parts.some((p) => p.onStart || p.onStop)) return undefined
  const label = (p: Lifecycle): string => (p.name ? `plugin ${p.name}` : 'src/hooks.ts')
  let started: Lifecycle[] = []
  const stop = async (app: RunningApp): Promise<void> => {
    const stopping = started
    started = []
    for (const p of stopping.reverse()) {
      try {
        unlessError(await p.onStop?.(app))
      } catch (e) {
        console.error(`[fyrqo] onStop of ${label(p)} failed:`, e)
      }
    }
  }
  return {
    async start(app) {
      for (const p of parts) {
        try {
          unlessError(await p.onStart?.(app))
        } catch (e) {
          // What started stops again, last first: a failed start leaves nothing running.
          await stop(app)
          throw new Error(
            `[fyrqo] onStart of ${label(p)} failed: ${e instanceof Error ? e.message : String(e)}`,
            {
              cause: e,
            },
          )
        }
        started.push(p)
      }
    },
    stop,
  }
}

/**
 * The app's `onStart` and `onStop` (RFC 0031 §5) around its handler: `start` and `stop` for the servers, and on hosts
 * that never call `start` (Workers, functions) the first request starts it. A start that failed is a 503, as on the
 * Rust runtime, and the next request tries again.
 */
export function serverLifecycle(
  respond: Handler,
  app: Pick<App, 'plugins' | 'hooks'> & Partial<Pick<App, 'options'>>,
  stores: (env: Record<string, unknown>) => ContextStores,
): Handler {
  // The plugins in order, then `src/hooks.ts`.
  const life = lifecycle([...(app.plugins?.plugins ?? []), ...(app.hooks ? [app.hooks] : [])])
  if (!life) return respond
  let env: Record<string, unknown> = {}
  const running = (): RunningApp => ({ env, ...stores(env) })
  const starting = new Starting(
    (from) => {
      env = from.env
      return life.start(running())
    },
    (e, first) => {
      if (first) console.error(e instanceof Error ? e.message : e)
    },
  )
  const now = answersAtOnce.get(respond) ?? respond
  // A client that left while the first request waited for `onStart`: nobody reads an answer, so the app runs nothing for
  // it (a 499, as for a disconnect mid-request, and not an error of the app's). Asked only then: on Deno the signal of a
  // request is made when something asks for it.
  const waited = (request: Request, platform: unknown): Maybe<Response> =>
    request.signal.aborted
      ? goneResponse(request, app.options?.dev ?? false)
      : now(request, platform)
  const respondNow = (request: Request, platform: unknown): Maybe<Response> =>
    starting.done
      ? now(request, platform)
      : starting
          .refusal(envOf(platform), platform)
          .then((refused) => refused ?? waited(request, platform))
  const wrapped: Handler = async (request, platform) => respondNow(request, platform)
  answersAtOnce.set(wrapped, respondNow)
  // What the handler carries stays on it.
  wrapped.served = respond.served
  wrapped.page = respond.page
  if (respond.init) wrapped.init = respond.init
  if (respond.ready) wrapped.ready = respond.ready
  if (respond.jobs) wrapped.jobs = respond.jobs
  if (respond.closeChannels) wrapped.closeChannels = respond.closeChannels
  if (respond.workers) wrapped.workers = respond.workers
  if (respond.failed) wrapped.failed = respond.failed
  wrapped.start = (from) => starting.run(from)
  wrapped.stop = () => life.stop(running())
  return wrapped
}
