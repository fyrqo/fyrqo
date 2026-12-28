import './setup.ts'
import { afterAll, beforeEach, expect, spyOn, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { fyrqo } from '../../src/cli/vite.ts'
import * as client from '../../src/cli/vite-client.ts'
import { renderToString } from '../../src/cli/vite-server.ts'
import { click, identical, nodes, removals } from './islands.ts'

/*
 * The entry points of `fyrqo/vite`: what its server helper renders is what its browser helper takes over. The first
 * component is the one in the guide.
 */
const dir = join(import.meta.dir, '.compiled-vite')
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const plugin = fyrqo()
plugin.configResolved({ root: dir, env: { DEV: true }, envPrefix: [] })

type Component = () => unknown
let seq = 0

/** The component `name` of a source, as Vite compiles it for the server and for the browser. */
async function load(source: string, name: string): Promise<{ server: Component; app: Component }> {
  const file = join(dir, `v${seq++}.tsx`)
  const module = async (ssr: boolean): Promise<Component> => {
    const { code } = plugin.transform(source, file, { ssr }) ?? { code: '' }
    const out = file.replace('.tsx', ssr ? '.server.js' : '.js')
    await Bun.write(
      out,
      code
        .replaceAll('virtual:fyrqo/dom', '#dom')
        .replaceAll('virtual:fyrqo/ssr', '#server/runtime'),
    )
    return (await import(out))[name]
  }
  return { server: await module(true), app: await module(false) }
}

/** Server HTML of `server` in a root of the page. */
async function page(server: Component): Promise<HTMLElement> {
  const root = document.createElement('main')
  root.innerHTML = await renderToString(server)
  document.body.append(root)
  return root
}

const guide = await Bun.file(join(import.meta.dir, '../../../../docs/guide/vite.md')).text()
const example = (title: string): string =>
  new RegExp(`\`\`\`tsx title="${title}"\\n([^]*?)\`\`\``).exec(guide)?.[1] ?? ''

const warn = spyOn(console, 'warn').mockImplementation(() => {})
beforeEach(() => warn.mockClear())
afterAll(() => warn.mockRestore())

test("the guide's counter keeps its text and its button", async () => {
  const { server, app } = await load(example('Counter.tsx'), 'Counter')
  const root = await page(server)
  const button = root.querySelector('button')
  expect(root.textContent).toBe('Count 0')
  client.hydrate(app, root)
  expect(root.textContent).toBe('Count 0')
  click(button)
  expect(root.textContent).toBe('Count 1')
  expect(root.querySelector('button') === button).toBe(true)
  expect(warn).not.toHaveBeenCalled()
})

test('values next to text, elements and components keep every node of the server', async () => {
  const { server, app } = await load(
    `import { For, Show, signal } from 'fyrqo'
const Badge = (props) => <b>{props.n} new</b>
export function Shop() {
  const n = signal(1)
  return <>
    <h1>Shop of {'Ann'}</h1>
    <p>{n.value} of {3} seen</p>
    <p><i>before</i><Badge n={n.value} /><i>after</i></p>
    <Show when={n.value > 1} fallback={<em>one</em>}><strong>many</strong></Show>
    <ul><li>first</li><For each={Array.from({ length: n.value }, (_, i) => i)}>{(i) => <li>No {i}</li>}</For><li>last</li></ul>
    <input name="q" />
    <button onClick={() => n.value++}>More</button>
  </>
}`,
    'Shop',
  )
  const root = await page(server)
  const text = (n: number): string =>
    `Shop of Ann${n} of 3 seenbefore${n} newafter${n > 1 ? 'many' : 'one'}first${Array.from({ length: n }, (_, i) => `No ${i}`).join('')}lastMore`
  expect(root.textContent).toBe(text(1))
  const before = nodes(root)
  const field = root.querySelector('input') as HTMLInputElement
  field.value = 'typed before the script came'
  expect(await removals(root, () => client.hydrate(app, root))).toEqual([])
  expect(identical(nodes(root), before)).toBe(true)
  expect(field.value).toBe('typed before the script came')
  click(root.querySelector('button'))
  expect(root.textContent).toBe(text(2))
  expect(warn).not.toHaveBeenCalled()
})

// `import.meta.env.DEV` is on in tests, with Bun 1.5 and newer. The release test (`scripts/starter-matrix.ts`) looks at
// a build.
const dev = Boolean(import.meta.env.DEV)
const named = async (): Promise<void> => {
  const { server, app } = await load(example('Counter.tsx'), 'Counter')
  const root = await page(server)
  root.prepend(document.createElement('hr'))
  client.hydrate(app, root)
  expect(root.innerHTML).toBe('<button>Count 0</button>')
  expect(warn).toHaveBeenCalledTimes(1)
  expect(warn.mock.calls[0]?.[1] === root).toBe(true)
}
// Not a skipped test: a skipped one says that something is missing on the machine.
if (dev) test('in development the console names an element that holds something else', named)
