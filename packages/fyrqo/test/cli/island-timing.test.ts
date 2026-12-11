import { afterAll, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { buildApp, island, PAGE, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

/** The island loader a build of `config` writes, as pages inline it. */
async function loader(config: string): Promise<string> {
  const root = create({
    'fyrqo.config.ts': config,
    'src/routes/+page.tsx': PAGE,
    'src/components/Cart.tsx': island(),
  })
  const server = dirname((await buildApp(root)).serverEntry)
  const manifest: unknown = JSON.parse(readFileSync(join(server, 'manifest.json'), 'utf8'))
  if (typeof manifest !== 'object' || manifest === null || !('loader' in manifest))
    throw new Error('no loader in the manifest')
  return String(manifest.loader)
}

/**
 * Runs a loader in a stand-in browser and connects one `client:idle` island: the margin it watches the viewport
 * with, and how long the island waits with and without `requestIdleCallback`.
 */
function timings(code: string): { margin: string | undefined; timeout: number; fallback: number } {
  const run = (
    idleCallback: boolean,
  ): { margin: string | undefined; idle?: number; timer?: number } => {
    const seen: { margin: string | undefined; idle?: number; timer?: number } = {
      margin: undefined,
    }
    let Island: (new () => { connectedCallback(): void }) | undefined
    class Element {
      dataset = { s: 'idle' }
      children: unknown[] = []
    }
    class Observer {
      constructor(_: unknown, options: { rootMargin?: string }) {
        seen.margin = options.rootMargin
      }
      observe(): void {}
      unobserve(): void {}
    }
    const idle = (_: unknown, options: { timeout: number }): void => {
      seen.idle = options.timeout
    }
    new Function(
      'window',
      'document',
      'HTMLElement',
      'IntersectionObserver',
      'customElements',
      'requestIdleCallback',
      'setTimeout',
      code,
    )(
      idleCallback ? { requestIdleCallback: idle } : {},
      { addEventListener: () => {} },
      Element,
      Observer,
      {
        // Not defined yet: the loader starts (it does nothing in a document that has one).
        get: () => undefined,
        define: (_: string, c: new () => { connectedCallback(): void }) => (Island = c),
      },
      idle,
      (_: unknown, ms: number) => {
        seen.timer = ms
      },
    )
    if (!Island) throw new Error('the loader defined no element')
    new Island().connectedCallback()
    return seen
  }
  const modern = run(true)
  const old = run(false)
  // With `requestIdleCallback`, its timeout and the bounding timer are the same wait.
  expect(modern.idle).toBe(modern.timer)
  return { margin: modern.margin, timeout: modern.timer ?? -1, fallback: old.timer ?? -1 }
}

test('`app.islands` sets when islands start loading: the built loader waits as configured', async () => {
  expect(timings(await loader('export default {}'))).toEqual({
    margin: '200px',
    timeout: 2000,
    fallback: 200,
  })
  expect(
    timings(
      await loader(
        "export default { app: { islands: { visibleMargin: '50%', idleTimeout: 750, idleFallback: 60 } } }",
      ),
    ),
  ).toEqual({ margin: '50%', timeout: 750, fallback: 60 })
  // One option set: the others keep their defaults.
  expect(
    timings(await loader("export default { app: { islands: { visibleMargin: '0px' } } }")),
  ).toEqual({ margin: '0px', timeout: 2000, fallback: 200 })
}, 90_000)
