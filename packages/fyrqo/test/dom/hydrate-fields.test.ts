import { afterEach, describe, expect, test } from 'bun:test'
import { hydrate, render } from '../../src/dom/index.ts'
import { type Island, islands, mismatches } from './islands.ts'

/*
 * The fields of an island before it starts: the visitor was faster than the script, or the browser put back what was
 * in them. What differs from the server's HTML stays and the state is told; the rest shows the state.
 */
const { serve } = islands('fields')

const form = `import { signal } from 'fyrqo'
export function Profile(props) {
  'use island'
  const state = {}
  const of = (key) => (state[key] ??= signal(props[key]))
  const heard = signal([])
  const hear = (e) => { heard.value = [...heard.value, e.target.id + ' ' + e.type] }
  const to = (key) => (e) => { of(key).value = e.currentTarget.value }
  return <form onInput={hear} onChange={hear}>
    <input id="name" value={of('name').value} onInput={to('name')} />
    <textarea id="bio" value={of('bio').value} onInput={to('bio')} />
    <select id="city" value={of('city').value} onChange={to('city')}>
      <option value="a">Aachen</option><option value="b">Bonn</option><option value="c">Celle</option>
    </select>
    <select id="tags" multiple value={of('tags').value} onChange={(e) => { of('tags').value = Array.from(e.currentTarget.options).filter((o) => o.selected).map((o) => o.value) }}>
      {['x', 'y', 'z'].map((tag) => <option value={tag}>{tag}</option>)}
    </select>
    <input id="news" type="checkbox" checked={of('news').value} onChange={() => { of('news').value = !of('news').value }} />
    <input id="free" type="radio" name="plan" checked={of('plan').value === 'free'} onChange={() => { of('plan').value = 'free' }} />
    <input id="pro" type="radio" name="plan" checked={of('plan').value === 'pro'} onChange={() => { of('plan').value = 'pro' }} />
    <output>{JSON.stringify(Object.fromEntries(Object.keys(state).sort().map((key) => [key, state[key].value])))}</output>
    <samp>{heard.value.join(', ')}</samp>
  </form>
}`
const server = { bio: 'Hello', city: 'a', name: 'Ann', news: false, plan: 'free', tags: ['x'] }
const visitor = {
  bio: 'Hello and more',
  city: 'c',
  name: 'Ann Smith',
  news: true,
  plan: 'pro',
  tags: ['y', 'z'],
}

const field = (el: Element, id: string): HTMLInputElement =>
  el.querySelector(`#${id}`) as HTMLInputElement

/** Puts values into the fields the way a browser does when it restores a page: without an event. */
function fill(el: Element, values: Partial<typeof server>): void {
  for (const id of ['name', 'bio', 'city'] as const)
    if (values[id] !== undefined) field(el, id).value = values[id]
  if (values.tags)
    for (const o of field(el, 'tags').querySelectorAll('option'))
      o.selected = values.tags.includes(o.value)
  if (values.news !== undefined) field(el, 'news').checked = values.news
  if (values.plan) field(el, values.plan).checked = true
}

const shown = (el: Element): typeof server => ({
  bio: field(el, 'bio').value,
  city: field(el, 'city').value,
  name: field(el, 'name').value,
  news: field(el, 'news').checked,
  plan: field(el, 'pro').checked ? 'pro' : 'free',
  tags: [...field(el, 'tags').querySelectorAll('option')]
    .filter((o) => o.selected)
    .map((o) => o.value),
})
const state = (el: Element): unknown => JSON.parse(el.querySelector('output')?.textContent ?? '')
const heard = (el: Element): string => el.querySelector('samp')?.textContent ?? ''

/** Starts the island as the loader does: `events` that waited for it are sent right after. */
async function start({ el, Comp }: Island, props: object, events?: () => void): Promise<void> {
  hydrate(() => Comp({ ...props }), el)
  await Promise.resolve().then(events)
  await new Promise((done) => setTimeout(done))
}

const both = (...ids: string[]): string => ids.map((id) => `${id} input, ${id} change`).join(', ')

/** The page is still loading: `finish` ends that, with the event which a browser sends last. */
function loading(): { finish: () => void } {
  let state = 'interactive'
  Object.defineProperty(document, 'readyState', { configurable: true, get: () => state })
  return {
    finish: () => {
      state = 'complete'
      window.dispatchEvent(new Event('pageshow'))
    },
  }
}
afterEach(() => {
  Reflect.deleteProperty(document, 'readyState')
})

describe('what a visitor put into the fields before the island started', () => {
  test('stays, and the state has it', async () => {
    const page = await serve(form, 'Profile', server)
    fill(page.el, visitor)
    const reports = mismatches(page.el)
    await start(page, server)
    expect(reports).toEqual([])
    expect(shown(page.el)).toEqual(visitor)
    expect(state(page.el)).toEqual(visitor)
    // One of each, as when a visitor changes a field. The option that went off tells nobody, as always.
    expect(heard(page.el)).toBe(both('name', 'bio', 'city', 'tags', 'news', 'pro'))
    // The state decides again from here on.
    field(page.el, 'name').value = 'Eve'
    field(page.el, 'name').dispatchEvent(new Event('input', { bubbles: true }))
    expect(state(page.el)).toEqual({ ...visitor, name: 'Eve' })
  })

  test('is in the state when an early click on a button, or an early submit, is sent', async () => {
    const source = `import { signal } from 'fyrqo'
export function Note(props) {
  'use island'
  const text = signal(props.text)
  const sent = signal('')
  const send = () => { sent.value = text.value }
  return <form data-reload="" onSubmit={send}><textarea value={text.value} onInput={(e) => { text.value = e.currentTarget.value }} /><button type="button" onClick={send}>Save</button><input type="button" value="Save" onClick={send} /><output>{sent.value}</output></form>
}`
    for (const [type, on] of [
      ['click', 'button'],
      ['click', 'input'],
      ['submit', 'form'],
    ] as const) {
      const page = await serve(source, 'Note', { text: 'old' })
      const text = page.el.querySelector('textarea') as HTMLTextAreaElement
      text.value = 'new'
      let sent: string | null | undefined
      await start(page, { text: 'old' }, () => {
        page.el.querySelector(on)?.dispatchEvent(new Event(type, { bubbles: true }))
        sent = page.el.querySelector('output')?.textContent
      })
      expect(sent).toBe('new')
      expect(text.value).toBe('new')
    }
  })

  test('is told once if the events of that change waited for the island', async () => {
    const page = await serve(form, 'Profile', server)
    fill(page.el, { name: 'Ann Smith', bio: 'Hello and more', city: 'b' })
    const send = (id: string, ...types: string[]) => {
      for (const type of types) field(page.el, id).dispatchEvent(new Event(type, { bubbles: true }))
    }
    await start(page, server, () => {
      send('bio', 'click', 'keydown', 'input', 'change')
      send('city', 'click', 'input', 'change')
      field(page.el, 'news').click()
    })
    const now = { ...server, name: 'Ann Smith', bio: 'Hello and more', city: 'b', news: true }
    expect(shown(page.el)).toEqual(now)
    expect(state(page.el)).toEqual(now)
    // The name was there before anything could hear of it.
    expect(heard(page.el)).toBe(both('bio', 'city', 'news', 'name'))
  })

  test('stays in one field while the next shows the state: a saved draft, a filter from the address', async () => {
    const saved = { ...visitor, name: 'Bob' }
    const page = await serve(form, 'Profile', server)
    fill(page.el, { name: 'Ann Smith' })
    await start(page, saved)
    expect(shown(page.el)).toEqual({ ...saved, name: 'Ann Smith' })
    expect(state(page.el)).toEqual({ ...saved, name: 'Ann Smith' })
    expect(heard(page.el)).toBe(both('name'))
  })

  test('reaches a field without a binding, and one among the children, but not another island', async () => {
    const page = await serve(
      `import { signal } from 'fyrqo'
export function Search(props) {
  'use island'
  const heard = signal([])
  return <form onInput={(e) => { heard.value = [...heard.value, e.target.name + '=' + e.target.value] }}><input name="q" /><output>{heard.value.join(' ')}</output>{props.children}</form>
}
export function Other() {
  'use island'
  return <input name="other" />
}
export function Page() { return <Search><input name="more" value="1" /><Other /></Search> }`,
      'Search',
      {},
      'Page',
    )
    for (const input of page.el.querySelectorAll('input')) input.value = 'x'
    await start(page, JSON.parse(page.data))
    expect(page.el.querySelector('output')?.textContent).toBe('q=x more=x')
  })
})

describe('a field nobody touched', () => {
  test('shows the state, and hears nothing', async () => {
    const page = await serve(form, 'Profile', server)
    await start(page, visitor)
    expect(shown(page.el)).toEqual(visitor)
    expect(state(page.el)).toEqual(visitor)
    expect(heard(page.el)).toBe('')
  })

  test('hears nothing either if its first value is of its own making', async () => {
    const page = await serve(
      `import { signal } from 'fyrqo'
export function Filter() {
  'use island'
  const heard = signal('')
  const hear = (e) => { heard.value += e.type }
  return <form onChange={hear} onInput={hear}><select><option>all</option><option>new</option></select><input type="checkbox" /><input type="radio" checked /><input type="range" /><input type="color" value="#FF0000" /><input type="date" value="soon" /><output>{heard.value}</output></form>
}`,
      'Filter',
    )
    await start(page, {})
    expect(page.el.querySelector('output')?.textContent).toBe('')
  })

  test('an option of its own, chosen by the state', async () => {
    const source = `import { signal } from 'fyrqo'
export function Lang(props) {
  'use island'
  const now = signal(props.now)
  return <div><select onChange={(e) => { now.value = e.currentTarget.value }}>{['en', 'de', 'fr'].map((l) => <option selected={l === now.value}>{l}</option>)}</select><output>{now.value}</output></div>
}`
    const saved = await serve(source, 'Lang', { now: 'en' })
    await start(saved, { now: 'fr' })
    expect(saved.el.querySelector('select')?.value).toBe('fr')
    const changed = await serve(source, 'Lang', { now: 'en' })
    const select = changed.el.querySelector('select') as HTMLSelectElement
    select.value = 'de'
    await start(changed, { now: 'en' })
    expect(select.value).toBe('de')
    expect(changed.el.querySelector('output')?.textContent).toBe('de')
  })
})

describe('a field the browser fills after the island started, while the page still loads', () => {
  test('tells the state when the page is there', async () => {
    const { finish } = loading()
    const page = await serve(form, 'Profile', server)
    await start(page, server)
    fill(page.el, visitor)
    expect(state(page.el)).toEqual(server)
    finish()
    expect(shown(page.el)).toEqual(visitor)
    expect(state(page.el)).toEqual(visitor)
    expect(heard(page.el)).toBe(both('name', 'bio', 'city', 'tags', 'news', 'pro'))
    // From now on only a visitor changes it.
    fill(page.el, server)
    window.dispatchEvent(new Event('pageshow'))
    expect(state(page.el)).toEqual(visitor)
  })

  test('tells it before a click or submit that could use it, and only once', async () => {
    for (const type of ['click', 'submit']) {
      const { finish } = loading()
      const page = await serve(form, 'Profile', server)
      await start(page, server)
      fill(page.el, visitor)
      let seen: unknown
      const target = document.createElement('form')
      // Not for the client router, if another test file has started it.
      target.dataset.reload = ''
      target.addEventListener(type, () => {
        seen = state(page.el)
      })
      page.el.append(target)
      target.dispatchEvent(new Event(type, { bubbles: true }))
      expect(seen).toEqual(visitor)
      const before = heard(page.el)
      finish()
      expect(heard(page.el)).toBe(before)
    }
  })

  test('tells it by its own event if the visitor goes on typing there', async () => {
    const { finish } = loading()
    const page = await serve(form, 'Profile', server)
    await start(page, server)
    fill(page.el, { name: 'Ann Smith', bio: 'Hello and more' })
    field(page.el, 'name').dispatchEvent(new Event('input', { bubbles: true }))
    expect(heard(page.el)).toBe('name input')
    expect(state(page.el)).toEqual({ ...server, name: 'Ann Smith' })
    finish()
    expect(heard(page.el)).toBe(`name input, ${both('bio')}`)
    expect(state(page.el)).toEqual({ ...server, name: 'Ann Smith', bio: 'Hello and more' })
  })

  test('tells it the text of a field that the visitor only clicked', async () => {
    const { finish } = loading()
    const page = await serve(form, 'Profile', server)
    await start(page, server)
    fill(page.el, { name: 'Ann Smith' })
    field(page.el, 'name').dispatchEvent(new Event('click', { bubbles: true }))
    finish()
    expect(state(page.el)).toEqual({ ...server, name: 'Ann Smith' })
    expect(heard(page.el)).toBe(both('name'))
  })

  test('is not taken for choices that come later, nor for what a widget makes of its field', async () => {
    const { finish } = loading()
    const page = await serve(
      `import { signal } from 'fyrqo'
export function City(props) {
  'use island'
  const list = signal([])
  const heard = signal('')
  const hear = (e) => { heard.value += e.target.name + ' ' }
  return <form onInput={hear} onChange={hear}>
    <input name="day" value="2024-01-02" ref={(el) => { el.value = '2 Jan 2024' }} />
    <select name="city" value="b">{list.value.map((o) => <option value={o}>{o}</option>)}</select>
    <button type="button" onClick={() => { list.value = ['a', 'b'] }}>load</button>
    <output>{heard.value}</output>
  </form>
}`,
      'City',
    )
    await start(page, {})
    page.el.querySelector('button')?.dispatchEvent(new Event('click', { bubbles: true }))
    await new Promise((done) => setTimeout(done))
    finish()
    expect(page.el.querySelector('select')?.value).toBe('b')
    expect(page.el.querySelector('input')?.value).toBe('2 Jan 2024')
    expect(page.el.querySelector('output')?.textContent).toBe('')
  })

  test('is not taken for what the state wrote itself', async () => {
    const { finish } = loading()
    const page = await serve(form, 'Profile', server)
    await start(page, server)
    // The visitor's own changes send their own events.
    const news = field(page.el, 'news')
    news.checked = true
    news.dispatchEvent(new Event('change', { bubbles: true }))
    expect(state(page.el)).toEqual({ ...server, news: true })
    finish()
    expect(state(page.el)).toEqual({ ...server, news: true })
    expect(heard(page.el)).toBe('news change')
  })
})

test('text that only an element without tags can hold shows the state: a preview, a style, data', async () => {
  const source = `export function Raw(props) {
  'use island'
  return <div><p innerHTML={props.html} /><style>{props.css}</style><script type="application/json">{props.json}</script><textarea>{props.text}</textarea></div>
}`
  const was = { html: '<b>old</b> &amp; "x"<br/>', css: 'p{color:red}', json: '[1]', text: 'old' }
  const now = { html: '<i>new</i>', css: 'p{color:blue}', json: '[2]', text: 'new' }
  const texts = (el: Element) => [
    el.querySelector('p')?.innerHTML,
    el.querySelector('style')?.textContent,
    el.querySelector('script')?.textContent,
    el.querySelector('textarea')?.value,
  ]
  const page = await serve(source, 'Raw', was)
  await start(page, now)
  expect(texts(page.el)).toEqual(Object.values(now))
  // The same HTML in other words is no change: its nodes stay.
  const same = await serve(source, 'Raw', was)
  const bold = same.el.querySelector('b')
  await start(same, was)
  expect(same.el.querySelector('b') === bold).toBe(true)
  // A drawn island writes them like any other.
  const drawn = await serve(source, 'Raw', was)
  render(() => drawn.Comp(now), drawn.el)
  expect(texts(drawn.el)).toEqual(Object.values(now))
})
