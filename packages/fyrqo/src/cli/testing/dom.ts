import { browserCompile } from './compile.ts'

/**
 * `fyrqo/test/dom`: preload it (`bunfig.toml`: `[test] preload = ["fyrqo/test/dom"]`) to render components in
 * tests. It registers a DOM (happy-dom, installed by the app: `bun add -d @happy-dom/global-registrator`) and
 * compiles `.tsx` as the browser build does, signals live.
 */
export async function registerDom(root = process.cwd()): Promise<void> {
  let registrator: unknown
  try {
    registrator = await import('@happy-dom/global-registrator')
  } catch {
    throw new Error(
      '[fyrqo/test] rendering needs happy-dom: bun add -d @happy-dom/global-registrator',
    )
  }
  const reg: unknown =
    registrator && typeof registrator === 'object'
      ? Reflect.get(registrator, 'GlobalRegistrator')
      : undefined
  if (!reg || (typeof reg !== 'object' && typeof reg !== 'function'))
    throw new Error('[fyrqo/test] happy-dom has no GlobalRegistrator')
  // The runtime's own network classes stay: server code in the same test run uses them.
  const keep = [
    'Request',
    'Response',
    'Headers',
    'fetch',
    'URL',
    'URLSearchParams',
    'AbortController',
    'AbortSignal',
    'ReadableStream',
  ]
  const native: [string, unknown][] = keep.map((k) => [k, Reflect.get(globalThis, k)])
  if (!Reflect.get(reg, 'isRegistered')) {
    const register: unknown = Reflect.get(reg, 'register')
    if (typeof register === 'function') register.call(reg, { url: 'http://localhost/' })
  }
  for (const [k, v] of native) Reflect.set(globalThis, k, v)
  Bun.plugin(browserCompile(root))
}
