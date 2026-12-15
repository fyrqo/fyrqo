/**
 * `pluginConformance` (RFC 0031): the checks a plugin passes to behave as the plugin API promises: where it runs in
 * the order, what its `derive` puts on `ctx`, what its rule is at each level, and its `onStart` / `onStop`. In the
 * style of `fyrqo/test/drivers`: a list of `{ name, run }` for any test runner.
 */
import type { ConformanceCheck } from '#data/conformance'
import type { EndpointModule, LayoutModule } from '#router'
import { createHandler, type Plugin, pluginHost, serverLifecycle } from '#server'

/** What the checks run the plugin with. */
export interface PluginConformanceOptions {
  /** The request the checks send (to `/x`, an endpoint); default a plain `GET`. Headers the plugin needs go here. */
  request?: RequestInit
  /** A value of its key in `rules` that its schema takes: the rules checks run with it. */
  rule?: unknown
  /** A value its schema refuses: the request then answers with the error page. */
  invalidRule?: unknown
  /** The environment `onStart` and `onStop` get. */
  env?: Record<string, unknown>
}

const fail = (what: string, message: string): never => {
  throw new Error(`plugin ${what}: ${message}`)
}
const same = (what: string, actual: unknown, expected: unknown): void => {
  const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)]
  if (a !== e) fail(what, `expected ${e}, got ${a}`)
}

/** What one run saw: the hooks in order, what `derive` returned, the rules its hooks got, the ctx inside. */
interface Seen {
  order: string[]
  derived: unknown
  rules: unknown[]
  inside: Record<string, unknown> | undefined
  status: number
}

/** The plugin wrapped to record itself, between two plugins that record theirs. */
function recorded(plugin: Plugin, seen: Seen): Plugin[] {
  const mark = (name: string, what: 'before' | 'after') => (): void => {
    seen.order.push(`${what} ${name}`)
  }
  const outer: Plugin = {
    name: 'conformance_outer',
    before: mark('outer', 'before'),
    after: mark('outer', 'after'),
  }
  const inner: Plugin = {
    name: 'conformance_inner',
    before: mark('inner', 'before'),
    after: mark('inner', 'after'),
  }
  const derive = plugin.derive
  const before = plugin.before
  const after = plugin.after
  const wrapped: Plugin = {
    ...plugin,
    ...(derive
      ? {
          async derive(ctx) {
            seen.derived = await derive.call(plugin, ctx)
            return seen.derived
          },
        }
      : {}),
    async before(ctx, rule) {
      seen.order.push('before plugin')
      seen.rules.push(rule)
      return before?.call(plugin, ctx, rule)
    },
    async after(input) {
      seen.order.push('after plugin')
      seen.rules.push(input.rule)
      return after?.call(plugin, input)
    },
  }
  return [outer, wrapped, inner]
}

/** Runs one request through an app with the plugin, its rule set by the endpoint (or by a layout, when `layout`). */
async function run(
  plugin: Plugin,
  options: PluginConformanceOptions,
  rules?: { level: 'layout' | 'endpoint'; value: unknown },
): Promise<Seen> {
  const seen: Seen = { order: [], derived: undefined, rules: [], inside: undefined, status: 0 }
  const set = rules ? { [plugin.name]: rules.value } : undefined
  const endpoint: EndpointModule = {
    GET: (ctx) => {
      seen.order.push('handler')
      seen.inside = Object.fromEntries(Object.entries(ctx))
      return new Response('conformance')
    },
  }
  const layout: LayoutModule = { default: () => '' }
  // Set with `Object.assign`: the plugin under test is any plugin, so its key need not be one of the app's `Rules`.
  if (set) Object.assign(rules?.level === 'layout' ? layout : endpoint, { rules: set })
  const routes = [{ id: '/x', pattern: '/x', layouts: [layout], endpoint }]
  const handler = createHandler({
    manifest: { islands: {}, loader: '' },
    routes,
    plugins: pluginHost(recorded(plugin, seen), routes),
    lifecycle: serverLifecycle,
  })
  const error = console.error
  console.error = () => {}
  try {
    seen.status = (await handler(new Request('http://localhost/x', options.request))).status
  } finally {
    console.error = error
  }
  return seen
}

/** The checks a plugin passes: order, derive, rules, lifecycle. */
export function pluginConformance(
  plugin: Plugin,
  options: PluginConformanceOptions = {},
): ConformanceCheck[] {
  const name = plugin.name
  const checks: ConformanceCheck[] = [
    {
      name: `plugin ${name}: order`,
      run: async () => {
        const seen = await run(plugin, options)
        const answered = !seen.order.includes('handler')
        const inside = ['before inner', 'handler', 'after inner']
        same(`${name}: order`, seen.order, [
          'before outer',
          'before plugin',
          ...(answered ? [] : inside),
          'after plugin',
          'after outer',
        ])
      },
    },
    {
      name: `plugin ${name}: derive`,
      run: async () => {
        const seen = await run(plugin, options)
        if (!plugin.derive) return
        if (seen.derived === undefined) return
        if (
          typeof seen.derived !== 'object' ||
          seen.derived === null ||
          Array.isArray(seen.derived)
        )
          fail(`${name}: derive`, 'returns an object of values')
        if (!seen.inside) return
        for (const [key, value] of Object.entries(seen.derived ?? {}))
          if (seen.inside[key] !== value)
            fail(`${name}: derive`, `\`ctx.${key}\` inside is not what derive returned`)
      },
    },
    {
      name: `plugin ${name}: no rule`,
      run: async () => {
        const seen = await run(plugin, options)
        if (seen.rules.some((r) => r !== undefined))
          fail(`${name}: no rule`, 'its hooks got a rule with no level setting one')
      },
    },
    {
      name: `plugin ${name}: null turns it off`,
      run: async () => {
        for (const level of ['layout', 'endpoint'] as const) {
          const seen = await run(plugin, options, { level, value: null })
          if (seen.order.includes('before plugin') || seen.order.includes('after plugin'))
            fail(`${name}: null`, `its hooks ran with \`rules.${name}: null\` on the ${level}`)
          if (!seen.order.includes('handler')) fail(`${name}: null`, 'the route did not run')
        }
      },
    },
  ]
  checks.push(...ruleChecks(plugin, options), lifecycleCheck(plugin, options))
  return checks
}

/** The checks of a plugin's rule: the same value at every level, and a value its schema refuses. */
function ruleChecks(plugin: Plugin, options: PluginConformanceOptions): ConformanceCheck[] {
  const name = plugin.name
  const checks: ConformanceCheck[] = []
  if (options.rule !== undefined) {
    const rule = options.rule
    checks.push({
      name: `plugin ${name}: rules`,
      run: async () => {
        const layout = await run(plugin, options, { level: 'layout', value: rule })
        const endpoint = await run(plugin, options, { level: 'endpoint', value: rule })
        if (layout.rules.length === 0) fail(`${name}: rules`, 'its hooks did not run')
        same(`${name}: rules (layout and endpoint)`, layout.rules, endpoint.rules)
      },
    })
  }
  if (options.invalidRule !== undefined) {
    const invalid = options.invalidRule
    checks.push({
      name: `plugin ${name}: a rule its schema refuses`,
      run: async () => {
        if (!plugin.rules) fail(`${name}: rules`, 'it has no `rules` schema to refuse the value')
        const seen = await run(plugin, options, { level: 'endpoint', value: invalid })
        if (seen.status !== 500 || seen.order.includes('handler'))
          fail(`${name}: rules`, `the refused rule answered ${seen.status}`)
      },
    })
  }
  return checks
}

/** `onStart` and `onStop`: each runs once, however often a host starts and stops. */
function lifecycleCheck(plugin: Plugin, options: PluginConformanceOptions): ConformanceCheck {
  const name = plugin.name
  return {
    name: `plugin ${name}: lifecycle`,
    run: async () => {
      const calls = { start: 0, stop: 0 }
      const { onStart, onStop } = plugin
      const counted: Plugin = {
        ...plugin,
        ...(onStart
          ? {
              onStart: (app) => {
                calls.start++
                return onStart.call(plugin, app)
              },
            }
          : {}),
        ...(onStop
          ? {
              onStop: (app) => {
                calls.stop++
                return onStop.call(plugin, app)
              },
            }
          : {}),
      }
      const handler = createHandler({
        manifest: { islands: {}, loader: '' },
        routes: [],
        plugins: pluginHost([counted], []),
        lifecycle: serverLifecycle,
      })
      if (!onStart && !onStop) {
        if (handler.start || handler.stop)
          fail(`${name}: lifecycle`, 'a start or stop with no hook')
        return
      }
      // Twice each: a host may call both more than once; each hook runs once.
      await handler.start?.(options.env ?? {})
      await handler.start?.(options.env ?? {})
      await handler.stop?.()
      await handler.stop?.()
      same(
        `${name}: lifecycle (onStart, onStop runs)`,
        [calls.start, calls.stop],
        [onStart ? 1 : 0, onStop ? 1 : 0],
      )
    },
  }
}
