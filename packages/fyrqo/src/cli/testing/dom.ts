import { browserCompile } from './compile.ts'
import { withDom } from './globals.ts'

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
  const register: unknown = Reflect.get(reg, 'register')
  if (!Reflect.get(reg, 'isRegistered') && typeof register === 'function')
    withDom(() => register.call(reg, { url: 'http://localhost/' }))
  Bun.plugin(browserCompile(root))
}
