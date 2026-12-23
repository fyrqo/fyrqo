import './setup.ts'
import { afterAll, describe, expect, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { compile } from '#compiler'
import { type RenderContext, renderToString, c as ssrCall } from '#server/runtime'
import { hydrate, render } from '../../src/dom/index.ts'

/*
 * The control-flow components and `<Image>` in compiled TSX, mounted, with the signals changed afterwards: what
 * the GPT audit of 2026-12-12 drove in three browsers (findings 73 to 77).
 */

let seq = 0
const dir = join(import.meta.dir, '.compiled-flow')
afterAll(() => rmSync(dir, { recursive: true, force: true }))

type Module = Record<string, unknown>
type Component = (props: Record<string, unknown>) => unknown

/** `fyrqo/image`'s component compiled for `mode`, as the build compiles it, next to the test modules. */
async function imageModule(mode: 'ssr' | 'dom'): Promise<string> {
  const src = join(import.meta.dir, '../../src/image/image.tsx')
  const { code } = compile(await Bun.file(src).text(), src, {
    mode,
    domRuntime: '#dom',
    ssrRuntime: '#server/runtime',
  })
  const file = join(dir, `image-${mode}.ts`)
  await Bun.write(file, code.replace("'./index.ts'", JSON.stringify(join(src, '../index.ts'))))
  return file
}

async function load(source: string, mode: 'ssr' | 'dom' = 'dom'): Promise<Module> {
  const image = await imageModule(mode)
  const { code } = compile(source.replace('fyrqo/image', image), 'island.tsx', {
    mode,
    id: 'src/island.tsx',
    domRuntime: '#dom',
    ssrRuntime: '#server/runtime',
  })
  const file = join(dir, `f${seq++}-${mode}-${Bun.hash(code)}.ts`)
  await Bun.write(file, code)
  return import(file)
}

/** Mounts `name` from compiled `source` into a fresh element in the document. */
async function mount(source: string, name: string): Promise<{ el: HTMLElement; m: Module }> {
  const m = await load(source)
  const el = document.createElement('div')
  document.body.append(el)
  render(() => (m[name] as Component)({}), el)
  return { el, m }
}

const click = (el: Element | null | undefined): void => {
  el?.dispatchEvent(new Event('click', { bubbles: true }))
}

const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms))

describe('Show (finding 73)', () => {
  test('the label and the action follow the account, straight from one to the next', async () => {
    const { el, m } = await mount(
      `import { Show, signal } from 'fyrqo'
export const user = signal<{ name: string } | null>({ name: 'Ada' })
export const chosen: string[] = []
export function Account() {
  return (
    <div>
      <Show when={user.value} fallback="guest">
        {(u) => <button onClick={() => chosen.push(u.name)}>{u.name}</button>}
      </Show>
    </div>
  )
}`,
      'Account',
    )
    const user = m.user as { value: { name: string } | null }
    const chosen = m.chosen as string[]
    expect(el.textContent).toBe('Ada')
    user.value = { name: 'Bea' }
    // Before: the label stayed "Ada" and the click chose Ada.
    expect(el.textContent).toBe('Bea')
    click(el.querySelector('button'))
    expect(chosen).toEqual(['Bea'])
    user.value = null
    expect(el.textContent).toBe('guest')
    user.value = { name: 'Cy' }
    click(el.querySelector('button'))
    expect(chosen).toEqual(['Bea', 'Cy'])
  })
})

describe('For with a key (finding 74)', () => {
  const ROWS = `import { For, signal } from 'fyrqo'
export interface Row { id: string; name: string }
export const rows = signal<Row[]>([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }])
export const picked: string[] = []
export const later: (() => void)[] = []
export function Rows() {
  return (
    <ul>
      <For each={rows.value} key={(r) => r.id}>
        {(row, i) => (
          <li>
            <button onClick={() => picked.push(rows.value[i()]?.id ?? '-')}>{row().name}{i()}</button>
            <button class="later" onClick={() => later.push(() => picked.push(rows.value[i()]?.id ?? '-'))}>later</button>
            <input class="draft" />
          </li>
        )}
      </For>
    </ul>
  )
}`
  type Row = { id: string; name: string }

  test('a moved row reads its current position; the item can change under the same key', async () => {
    const { el, m } = await mount(ROWS, 'Rows')
    const rows = m.rows as { value: Row[] }
    const picked = m.picked as string[]
    const later = m.later as (() => void)[]
    const labels = (): string[] =>
      [...el.querySelectorAll('li > button:first-child')].map((b) => b.textContent ?? '')
    const [a, b] = rows.value as [Row, Row]
    const [liA, liB] = [...el.querySelectorAll('li')]
    expect(labels()).toEqual(['A0', 'B1'])

    // A delayed click, asked for before the move and run after it.
    click(el.querySelector('li .later'))
    rows.value = [b, a]
    expect(labels()).toEqual(['B0', 'A1'])
    click(el.querySelector('li button'))
    expect(picked).toEqual(['b'])
    for (const run of later.splice(0)) run()
    expect(picked).toEqual(['b', 'a'])
    const moved = [...el.querySelectorAll('li')]
    expect(moved[0] === liB && moved[1] === liA).toBe(true)

    // Prepend and removal.
    rows.value = [{ id: 'c', name: 'C' }, b, a]
    expect(labels()).toEqual(['C0', 'B1', 'A2'])
    rows.value = [b, { id: 'c', name: 'C' }]
    expect(labels()).toEqual(['B0', 'C1'])
    expect(liA?.isConnected).toBe(false)
    expect(el.querySelectorAll('li')[0] === liB).toBe(true)
  })

  test('focus and typed input stay when the item changes under its key', async () => {
    const { el, m } = await mount(ROWS, 'Rows')
    const rows = m.rows as { value: Row[] }
    rows.value = [
      { id: 'a', name: 'A' },
      { id: 'b', name: 'B' },
    ]
    const input = el.querySelectorAll<HTMLInputElement>('.draft')[1] as HTMLInputElement
    input.focus()
    input.value = 'unsent'
    // A refetch: new objects, the same keys, one changed name.
    rows.value = [
      { id: 'a', name: 'A' },
      { id: 'b', name: 'Bea' },
    ]
    expect(el.querySelectorAll('.draft')[1] === input).toBe(true)
    expect(document.activeElement === input).toBe(true)
    expect(input.value).toBe('unsent')
    expect(el.querySelectorAll('li > button:first-child')[1]?.textContent).toBe('Bea1')
    // A row added before it moves it down without recreating it.
    rows.value = [{ id: 'z', name: 'Z' }, ...rows.value]
    expect(el.querySelectorAll('.draft')[2] === input).toBe(true)
    expect(input.value).toBe('unsent')
    expect(el.querySelectorAll('li > button:first-child')[2]?.textContent).toBe('Bea2')
  })

  test('duplicate keys keep a row each', async () => {
    const { el, m } = await mount(ROWS, 'Rows')
    const rows = m.rows as { value: Row[] }
    rows.value = [
      { id: 'a', name: 'A1' },
      { id: 'a', name: 'A2' },
    ]
    const [first, second] = [...el.querySelectorAll('li')]
    expect(el.textContent).toBe('A10laterA21later')
    rows.value = [
      { id: 'b', name: 'B' },
      { id: 'a', name: 'A1' },
      { id: 'a', name: 'A2' },
    ]
    const after = [...el.querySelectorAll('li')]
    expect(after[1] === first && after[2] === second).toBe(true)
    expect(el.textContent).toBe('B0laterA11laterA22later')
  })
})

describe('For over a `reactive` list', () => {
  const TODOS = `import { For } from 'fyrqo'
import { reactive } from 'fyrqo/store'
export const state = reactive({ items: [{ id: 1, text: 'one' }, { id: 2, text: 'two' }, { id: 3, text: 'three' }] })
export const ByItem = () => (
  <ul>
    <For each={state.items}>
      {(item) => (
        <li>
          <button onClick={() => state.items.splice(state.items.indexOf(item), 1)}>{item.text}</button>
          <input />
        </li>
      )}
    </For>
  </ul>
)
export const ByKey = () => (
  <ul>
    <For each={state.items} key={(item) => item.id}>
      {(item) => (
        <li>
          <button onClick={() => state.items.splice(state.items.indexOf(item()), 1)}>{item().text}</button>
          <input />
        </li>
      )}
    </For>
  </ul>
)`
  interface Item {
    id: number
    text: string
  }

  for (const name of ['ByItem', 'ByKey'])
    test(`${name}: a filter keeps the other rows and what was typed in them`, async () => {
      const { el, m } = await mount(TODOS, name)
      const state = m.state as { items: Item[] }
      const rows = (): HTMLLIElement[] => [...el.querySelectorAll('li')]
      const [, two, three] = rows()
      const note = two?.querySelector('input') as HTMLInputElement
      note.value = 'typed'
      state.items = state.items.filter((item) => item.id !== 1)
      expect(el.textContent).toBe('twothree')
      expect(rows()[0] === two && rows()[1] === three).toBe(true)
      state.items = [{ id: 4, text: 'four' }, ...state.items]
      expect(el.textContent).toBe('fourtwothree')
      expect(rows()[1] === two && note.isConnected && note.value === 'typed').toBe(true)
    })

  for (const name of ['ByItem', 'ByKey'])
    test(`${name}: a change in place is drawn, and a row finds and removes itself`, async () => {
      const { el, m } = await mount(TODOS, name)
      const state = m.state as { items: Item[] }
      const two = el.querySelectorAll('li')[1]
      state.items.push({ id: 4, text: 'four' })
      expect(el.textContent).toBe('onetwothreefour')
      click(el.querySelector('button'))
      expect(el.textContent).toBe('twothreefour')
      state.items.reverse()
      expect(el.textContent).toBe('fourthreetwo')
      expect(el.querySelectorAll('li')[2] === two).toBe(true)
      const [first] = state.items
      if (first) first.text = '4'
      expect(el.textContent).toBe('4threetwo')
      state.items.length = 0
      expect(el.textContent).toBe('')
    })
})

describe('ErrorBoundary retry (finding 75)', () => {
  const RETRY = `import { ErrorBoundary, signal } from 'fyrqo'
export const counts = { attempts: 0, clicks: 0 }
export let failUntil = 1
export const setFailUntil = (n: number) => { failUntil = n }
export const later = signal(0)
function Flaky() {
  counts.attempts++
  if (counts.attempts <= failUntil) throw new Error('attempt ' + counts.attempts)
  return <p class="ok">{later.value > 0 ? (() => { throw new Error('after mount') })() : 'ready'}</p>
}
export function Panel() {
  return (
    <div>
      <ErrorBoundary fallback={(e, reset) => (
        <button onClick={() => { counts.clicks++; reset() }}>{(e as Error).message}</button>
      )}>
        <Flaky />
      </ErrorBoundary>
    </div>
  )
}`
  interface Counts {
    attempts: number
    clicks: number
  }

  test('a failure in the first render: one click, one new attempt', async () => {
    const { el, m } = await mount(RETRY, 'Panel')
    const counts = m.counts as Counts
    expect(el.textContent).toBe('attempt 1')
    click(el.querySelector('button'))
    // Before: one click, one render, and Retry stayed.
    expect(counts).toEqual({ attempts: 2, clicks: 1 })
    expect(el.textContent).toBe('ready')
  })

  test('repeated failures: each click is one attempt', async () => {
    const m = await load(RETRY)
    ;(m.setFailUntil as (n: number) => void)(3)
    const el = document.createElement('div')
    document.body.append(el)
    render(() => (m.Panel as Component)({}), el)
    const counts = m.counts as Counts
    expect(el.textContent).toBe('attempt 1')
    click(el.querySelector('button'))
    expect(el.textContent).toBe('attempt 2')
    click(el.querySelector('button'))
    expect(el.textContent).toBe('attempt 3')
    click(el.querySelector('button'))
    expect(el.textContent).toBe('ready')
    expect(counts).toEqual({ attempts: 4, clicks: 3 })
  })

  test('an error after mounting: one click, one attempt', async () => {
    const m = await load(RETRY)
    ;(m.setFailUntil as (n: number) => void)(0)
    const el = document.createElement('div')
    document.body.append(el)
    render(() => (m.Panel as Component)({}), el)
    const counts = m.counts as Counts
    const later = m.later as { value: number }
    expect(el.textContent).toBe('ready')
    later.value = 1
    expect(el.textContent).toBe('after mount')
    later.value = 0
    click(el.querySelector('button'))
    expect(el.textContent).toBe('ready')
    expect(counts).toEqual({ attempts: 2, clicks: 1 })
  })
})

describe('Await (finding 76)', () => {
  const RECORD = `import { Await, signal } from 'fyrqo'
export interface Rec { id: string }
export const request = signal<Promise<Rec> | Rec>({ id: 'none' })
export const counts = { renders: 0 }
export function Editor() {
  return (
    <section>
      <Await value={request.value} fallback={<p class="wait">own</p>} error={(e) => <p class="err">{(e as Error).message}</p>}>
        {(rec) => {
          counts.renders++
          return <form><h2>{rec.id}</h2><input class="draft" /></form>
        }}
      </Await>
    </section>
  )
}`
  type Rec = { id: string }
  /** A promise and its controls. */
  const deferred = <T>() => {
    let resolve = (_: T): void => {}
    let reject = (_: unknown): void => {}
    const promise = new Promise<T>((res, rej) => {
      resolve = res
      reject = rej
    })
    promise.catch(() => {})
    return { promise, resolve, reject }
  }

  async function editing() {
    const { el, m } = await mount(RECORD, 'Editor')
    const request = m.request as { value: Promise<Rec> | Rec }
    const counts = m.counts as { renders: number }
    const a = deferred<Rec>()
    const b = deferred<Rec>()
    request.value = a.promise
    request.value = b.promise
    expect(el.querySelector('.wait')).not.toBeNull()
    b.resolve({ id: 'B' })
    await tick()
    expect(el.querySelector('h2')?.textContent).toBe('B')
    const input = el.querySelector<HTMLInputElement>('.draft') as HTMLInputElement
    input.value = 'Save B'
    input.focus()
    return { el, request, counts, a, input }
  }

  test('a late success of an older request keeps the newer record and its draft', async () => {
    const { el, counts, a, input } = await editing()
    const renders = counts.renders
    a.resolve({ id: 'A' })
    await tick()
    // Before: B rendered again, with a new, empty input.
    expect(counts.renders).toBe(renders)
    expect(el.querySelector('.draft') === input).toBe(true)
    expect(input.value).toBe('Save B')
    expect(document.activeElement === input).toBe(true)
    expect(el.querySelector('h2')?.textContent).toBe('B')
  })

  test('a late rejection of an older request changes nothing either', async () => {
    const { el, counts, a, input } = await editing()
    const renders = counts.renders
    a.reject(new Error('A failed'))
    await tick()
    expect(counts.renders).toBe(renders)
    expect(el.querySelector('.err')).toBeNull()
    expect(el.querySelector('.draft') === input).toBe(true)
    expect(input.value).toBe('Save B')
  })

  test('rapid refresh: only the last request renders, once', async () => {
    const { el, m } = await mount(RECORD, 'Editor')
    const request = m.request as { value: Promise<Rec> | Rec }
    const counts = m.counts as { renders: number }
    const start = counts.renders
    const all = ['1', '2', '3', '4'].map((id) => ({ id, d: deferred<Rec>() }))
    for (const { d } of all) request.value = d.promise
    // They answer in reverse order: the current one first.
    for (const { id, d } of all.reverse()) d.resolve({ id })
    await tick()
    expect(el.querySelector('h2')?.textContent).toBe('4')
    expect(counts.renders - start).toBe(1)
    // The current request's own outcome still renders: a plain value, then a rejection.
    request.value = { id: 'plain' }
    expect(el.querySelector('h2')?.textContent).toBe('plain')
    const failing = deferred<Rec>()
    request.value = failing.promise
    failing.reject(new Error('gone'))
    await tick()
    expect(el.querySelector('.err')?.textContent).toBe('gone')
  })

  test('a request that settles after the region is gone does nothing', async () => {
    const m = await load(RECORD)
    const request = m.request as { value: Promise<Rec> | Rec }
    const counts = m.counts as { renders: number }
    const el = document.createElement('div')
    const pending = deferred<Rec>()
    request.value = pending.promise
    const dispose = render(() => (m.Editor as Component)({}), el)
    const start = counts.renders
    dispose()
    pending.resolve({ id: 'late' })
    await tick()
    expect(counts.renders).toBe(start)
  })
})

describe('Image (finding 77)', () => {
  const PROFILE = `import { Image } from 'fyrqo/image'
import { signal } from 'fyrqo'
export const person = signal({ src: '/Ada.png', alt: 'Ada', width: 64 })
export const photo = signal<{ src: string; width: number; height: number; format: string; files?: Record<string, Record<string, string>> } | string>('/plain.png')
export function Profile() {
  return (
    <div>
      <Image src={person.value.src} alt={person.value.alt} width={person.value.width} />
      <img src={person.value.src} alt={person.value.alt} />
      <span class="photo"><Image src={photo.value} alt="photo" /></span>
      <button onClick={() => (person.value = { src: '/Bea.png', alt: 'Bea', width: 64 })}>next</button>
    </div>
  )
}`

  test('src, alt and width follow the record on the same element', async () => {
    const { el, m } = await mount(PROFILE, 'Profile')
    const person = m.person as { value: { src: string; alt: string; width: number } }
    const image = el.querySelector('img') as HTMLImageElement
    expect(image.getAttribute('src')).toBe('/Ada.png')
    person.value = { src: '/Bea.png', alt: 'Bea', width: 96 }
    // Before: the framework's image kept /Ada.png and Ada while the native one moved on.
    expect(el.querySelector('img') === image).toBe(true)
    expect(image.getAttribute('src')).toBe('/Bea.png')
    expect(image.getAttribute('alt')).toBe('Bea')
    expect(image.getAttribute('width')).toBe('96')
    expect(el.querySelectorAll('img')[1]?.getAttribute('src')).toBe('/Bea.png')
    person.value = { src: '/Cy.png', alt: 'Cy', width: 96 }
    expect(image.getAttribute('src')).toBe('/Cy.png')
    expect(image.getAttribute('alt')).toBe('Cy')
  })

  test('a plain image becomes responsive and back: srcset, dimensions, sources', async () => {
    const { el, m } = await mount(PROFILE, 'Profile')
    const photo = m.photo as { value: unknown }
    const slot = el.querySelector('.photo') as HTMLElement
    expect(slot.innerHTML).toBe(
      '<img src="/plain.png" alt="photo" loading="lazy" decoding="async">',
    )
    photo.value = {
      src: '/a-800.jpg',
      width: 800,
      height: 400,
      format: 'jpeg',
      files: {
        webp: { '400': '/a-400.webp', '800': '/a-800.webp' },
        jpeg: { '400': '/a-400.jpg', '800': '/a-800.jpg' },
      },
    }
    const picture = slot.querySelector('picture')
    expect(picture?.querySelector('source')?.getAttribute('srcset')).toBe(
      '/a-400.webp 400w, /a-800.webp 800w',
    )
    const img = slot.querySelector('img') as HTMLImageElement
    expect(img.getAttribute('srcset')).toBe('/a-400.jpg 400w, /a-800.jpg 800w')
    expect(img.getAttribute('width')).toBe('800')
    expect(img.getAttribute('height')).toBe('400')
    photo.value = '/other.png'
    expect(slot.querySelector('picture')).toBeNull()
    expect(slot.innerHTML).toBe(
      '<img src="/other.png" alt="photo" loading="lazy" decoding="async">',
    )
  })

  test('hydration adopts the server image unchanged, then follows the record', async () => {
    const server = await load(PROFILE, 'ssr')
    const browser = await load(PROFILE, 'dom')
    const ctx: RenderContext = { resolveIsland: () => '/island.js', islands: [], dev: false }
    const html = renderToString(() => ssrCall(server.Profile as Component, {}), ctx)
    const host = document.createElement('div')
    host.innerHTML = html
    const island = host.querySelector('fyrqo-island') as HTMLElement
    const el = document.createElement('x-island')
    el.innerHTML = island.innerHTML
    document.body.append(el)
    const before = el.innerHTML
    const image = el.querySelector('img')
    const changed: string[] = []
    const observer = new MutationObserver((records) => {
      for (const r of records)
        changed.push(r.type === 'attributes' ? `@${r.attributeName}` : r.type)
    })
    observer.observe(el, { childList: true, subtree: true, attributes: true })
    hydrate(() => (browser.__fi_Profile as Component)({}), el)
    await tick()
    expect(changed).toEqual([])
    expect(el.innerHTML).toBe(before)
    expect(el.querySelector('img') === image).toBe(true)
    click(el.querySelector('button'))
    expect(el.querySelector('img') === image).toBe(true)
    expect(image?.getAttribute('src')).toBe('/Bea.png')
    observer.disconnect()
  })
})

test('Show tracks writes to sibling signals immediately after opening', async () => {
  const { el } = await mount(
    `import { Show, signal, computed } from 'fyrqo'
export function Measurements() {
  const visible = signal(false), enabled = signal(true), length = signal(0), samples = signal<number[]>([])
  const label = computed(() => length.value + ' cm'), count = computed(() => samples.value.length)
  function open() {
    visible.value = true
    length.value = 12.5
    samples.value = [1,2,3,4]
  }
  return <div><button onClick={open}>Open</button><Show when={visible.value && enabled.value}>
    <x-readout value={label.value}>{count.value}</x-readout>
  </Show></div>
}`,
    'Measurements',
  )
  click(el.querySelector('button'))
  const readout = el.querySelector('x-readout')
  expect(readout?.textContent).toBe('4')
  expect(readout).toHaveProperty('value', '12.5 cm')
})
