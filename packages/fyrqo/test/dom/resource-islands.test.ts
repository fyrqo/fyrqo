import { afterEach, expect, test } from 'bun:test'
import { hydrate } from '../../src/dom/index.ts'
import { islands, mismatches } from './islands.ts'

/* An island whose data comes from `resource()`: its server HTML is what the browser shows first. */

const { serve } = islands('resource-islands')
afterEach(() => {
  document.body.replaceChildren()
  sessionStorage.clear()
})

/** How often a component ran in the browser, and a fetcher. */
const ran = { setup: 0, fetch: 0 }
Reflect.set(globalThis, 'ran', ran)

const view = (name: string, args: string): string => `export function ${name}() {
  'use island'
  globalThis.ran.setup++
  const r = resource(${args})
  return (
    <section>
      <Show when={!r.loading.value} fallback={<p>Loading</p>}><b>{r.data.value}</b></Show>
      <i>{r.status.value}</i>
    </section>
  )
}`

const SOURCE = `import { Show } from 'fyrqo'
import { resource } from 'fyrqo/store'
const get = async () => {
  globalThis.ran.fetch++
  return 'fetched'
}
${view('First', 'get')}
${view('Kept', "get, { cacheKey: 'kept' }")}
${view('Known', "get, { initial: 'known' }")}
${view('Fresh', "get, { initial: 'known', staleTime: 9000 }")}
${view('None', '() => null, get')}`

const text = (el: Element): string =>
  [...el.querySelectorAll('p, b, i')].map((x) => `${x.localName}:${x.textContent}`).join(' ')

for (const [name, first, later, fetch] of [
  ['First', 'p:Loading i:loading', 'b:fetched i:success', 1],
  ['Kept', 'p:Loading i:loading', 'b:fetched i:success', 1],
  ['Fresh', 'b:known i:success', 'b:known i:success', 0],
  ['None', 'b: i:idle', 'b: i:idle', 0],
] as const)
  test(`the server shows what the browser shows first: ${name}`, async () => {
    const { el, Comp } = await serve(SOURCE, name)
    const problems = mismatches(el)
    expect(text(el)).toBe(first)
    Object.assign(ran, { setup: 0, fetch: 0 })
    const dispose = hydrate(() => Comp({}), el)
    expect(text(el)).toBe(first)
    await Bun.sleep(5)
    expect(text(el)).toBe(later)
    expect([ran, problems]).toEqual([{ setup: 1, fetch }, []])
    dispose()
  })

test('with `initial` the server shows the data, and the island fetches it once', async () => {
  const { el, Comp } = await serve(SOURCE, 'Known')
  expect(text(el)).toBe('b:known i:success')
  Object.assign(ran, { setup: 0, fetch: 0 })
  const dispose = hydrate(() => Comp({}), el)
  // This view follows `loading`, which a refresh is too.
  expect(text(el)).toBe('p:Loading i:refreshing')
  await Bun.sleep(5)
  expect(text(el)).toBe('b:fetched i:success')
  expect(ran).toEqual({ setup: 1, fetch: 1 })
  dispose()
})
