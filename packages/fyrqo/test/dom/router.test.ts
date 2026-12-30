import './setup.ts'
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import {
  NAV_CSS_TIMEOUT,
  NAV_FETCH_TIMEOUT,
  NAV_FRAME_TIMEOUT,
  NAV_PREFETCH_TTL,
  NAV_STEP_TIMEOUT,
} from '#config/defaults-navigation'
import {
  afterNavigate,
  beforeNavigate,
  dropPrefetched,
  historyLayer,
  navigate,
  navigation,
  refresh,
  shared,
} from '../../src/dom/navigation.ts'
import type { FileRules } from '../../src/i18n/choose.ts'

interface Page {
  html: string
  status?: number
  type?: string
  url?: string
  cacheControl?: string
  disposition?: string
  retryAfter?: string
  /** The connection is lost after the first piece of it. */
  cut?: boolean
  /** The server says that the session ended or another one began. */
  session?: boolean
  /** Where only the document can go. */
  to?: string
  /** Its `Content-Security-Policy`. */
  policy?: string
}
const pages: Record<string, Page> = {
  '/_fyrqo/loading.json': {
    html: JSON.stringify([
      {
        test: '^(?:/|$)',
        html: '<p class="skeleton">Loading…</p>',
        in: { es: '<p class="skeleton">Cargando…</p>' },
      },
    ]),
    type: 'application/json',
  },
}
/** Hold a response until released, to look at the page mid-navigation. */
let gate: Promise<void> | null = null
const observed: Element[] = []
let notify: (entries: { isIntersecting: boolean; target: Element }[]) => void = () => {}
let loadingFetched = (): void => {}
const loadingReady = new Promise<void>((r) => {
  loadingFetched = r
})
const requests: {
  path: string
  method: string
  nav: string | null
  body?: string
  key?: string | null
  type?: string | null
}[] = []
/** Addresses that nobody answers. */
const down = new Set(['/boom'])
/** The signal each path was last fetched with: an aborted one is a request the router gave up. */
const signals: Record<string, AbortSignal | null | undefined> = {}
/** Resolves once the last response for a path has been read to its end. */
const read: Record<string, Promise<void>> = {}
/** Per-path response delay (ms); an aborted request rejects like a real fetch. */
const delays: Record<string, number> = {}

// Exercise per-app limits without allocating megabytes of test HTML.
const maxEntries = 7
const maxBytes = 80_000
const doc_ = (title: string, main: string, extraHead = ''): string =>
  `<!doctype html><html lang="en"><head><title>${title}</title><meta name="fyrqo-nav" content='{"build":"b1","showAfter":0,"loadingAfter":0,"prefetch":"viewport","prefetchMaxEntries":${maxEntries},"prefetchMaxBytes":${maxBytes},"loading":"/_fyrqo/loading.json"}'>${extraHead}</head><body><header id="top"><a href="/a">A</a><a href="/b">B</a></header><main><fyrqo-outlet>${main}</fyrqo-outlet></main></body></html>`

/** What a browser does on submit; happy-dom's requestSubmit() doesn't dispatch the event. */
const submit = (form: HTMLFormElement): void => {
  const submitter = form.querySelector('button')
  form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter }))
}

/** Whether the router takes a click on `link`. (Heard after it, so that the browser does not follow the link here.) */
const takes = (link: Element | null | undefined): boolean => {
  let taken = false
  const last = (e: Event): void => {
    taken = e.defaultPrevented
    e.preventDefault()
  }
  addEventListener('click', last, { once: true })
  link?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  return taken
}

const ended = (): Promise<CustomEvent> =>
  new Promise((resolve) =>
    document.addEventListener('fyrqo:navigate-end', (e) => resolve(e as CustomEvent), {
      once: true,
    }),
  )

const nativeFetch = globalThis.fetch
const nativeBlob = Response.prototype.blob
// Other test files share this process: give them the real fetch back, and a page that no router works on.
afterAll(() => {
  globalThis.fetch = nativeFetch
  Response.prototype.blob = nativeBlob
  Reflect.deleteProperty(document.body, '$$tag')
  shared.state.value = 'idle'
  shared.to.value = null
  shared.progress.value = 0
})

/** A browser that takes no more changes of the history: Safari after 100 in ten seconds, Firefox after 200. */
const refuse = () =>
  spyOn(history, 'replaceState').mockImplementation(() => {
    throw new DOMException('The operation is insecure.', 'SecurityError')
  })

beforeAll(async () => {
  // As in browsers: the headers say the type of a file. Bun 1.4 forgets it for one that it reads from a stream.
  Response.prototype.blob = async function (this: Response) {
    const file = await nativeBlob.call(this)
    return file.type ? file : new Blob([file], { type: this.headers.get('content-type') ?? '' })
  }
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request =
      input instanceof Request ? input : new Request(new URL(String(input), location.href), init)
    const { method, headers } = request
    const url = new URL(request.url)
    const body = request.body ? await request.text() : undefined
    if (url.pathname === '/_fyrqo/loading.json') loadingFetched()
    else
      requests.push({
        path: url.pathname + url.search,
        method,
        nav: headers.get('x-fyrqo-nav'),
        ...(body
          ? { body, key: headers.get('idempotency-key'), type: headers.get('content-type') }
          : {}),
      })
    signals[url.pathname] = init?.signal
    if (down.has(url.pathname)) throw new TypeError('network down')
    if (gate && url.pathname !== '/_fyrqo/loading.json') await gate
    // Fails once it has made the visitor wait: after the `+loading` page showed.
    if (url.pathname === '/late-boom') throw new TypeError('network down')
    if (delays[url.pathname]) {
      await new Promise((r) => setTimeout(r, delays[url.pathname]))
      if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    }
    const page = pages[url.pathname] ?? { html: doc_('Missing', '<h1>404</h1>'), status: 404 }
    // The body in one piece, closed when the reader comes back for more: by then the router has all of it.
    let whole = (): void => {}
    read[url.pathname] = new Promise((r) => {
      whole = r
    })
    const bytes = new TextEncoder().encode(page.html)
    let sent = false
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent) {
          if (page.cut) controller.error(new TypeError('network down'))
          else controller.close()
          whole()
        } else {
          sent = true
          controller.enqueue(bytes)
        }
      },
    })
    const { status = 200 } = page
    const res = new Response(status === 204 ? null : stream, {
      status,
      headers: {
        'content-type': page.type ?? 'text/html; charset=utf-8',
        ...(page.cacheControl ? { 'cache-control': page.cacheControl } : {}),
        ...(page.disposition ? { 'content-disposition': page.disposition } : {}),
        ...(page.retryAfter ? { 'retry-after': page.retryAfter } : {}),
        ...(page.session ? { 'x-fyrqo-nav': 'session' } : {}),
        ...(page.to ? { location: page.to } : {}),
        ...(page.policy ? { 'content-security-policy': page.policy } : {}),
      },
    })
    return Object.defineProperties(res, {
      url: { value: page.url ? new URL(page.url, location.href).href : url.href },
      redirected: { value: page.url !== undefined },
    })
  }) as typeof fetch
  document.documentElement.innerHTML = new DOMParser().parseFromString(
    doc_('Start', '<h1>Start</h1>'),
    'text/html',
  ).documentElement.innerHTML
  globalThis.IntersectionObserver = class {
    constructor(cb: typeof notify) {
      notify = cb
    }
    observe(el: Element): void {
      observed.push(el)
    }
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof IntersectionObserver
  // `css.split` on, as its build defines it: the router's stylesheet code runs (the last describe tests it).
  Object.assign(globalThis, { __FYRQO_CSS_SPLIT__: true })
  // It starts also where the app has just used up what the browser allows. Then the entry gets its note after all.
  const refused = refuse()
  await import('../../src/dom/router.ts')
  expect(refused.mock.calls[0]?.[0]).toEqual({ fyrqo: 1, fyrqoIndex: 0 })
  refused.mockRestore()
  history.replaceState({ fyrqo: 1, fyrqoIndex: 0 }, '')
})

describe('client router', () => {
  test('a link click fetches the page and morphs it in, keeping unchanged nodes', async () => {
    pages['/a'] = {
      html: doc_('Page A', '<h1>A</h1><p>alpha</p>', '<meta name="description" content="about a">'),
    }
    const header = document.getElementById('top')
    const states: string[] = []
    const off = afterNavigate((nav) => states.push(`after:${nav.to.pathname}`))
    const done = ended()
    ;(document.querySelector('a[href="/a"]') as HTMLAnchorElement).click()
    expect(navigation.state.value).toBe('loading')
    await done
    off()
    expect(location.pathname).toBe('/a')
    expect(document.title).toBe('Page A')
    expect(document.querySelector('h1')?.textContent).toBe('A')
    expect(document.getElementById('top')).toBe(header)
    expect(document.querySelector('meta[name="description"]')?.getAttribute('content')).toBe(
      'about a',
    )
    expect(navigation.state.value).toBe('idle')
    expect(states).toEqual(['after:/a'])
    expect(requests.at(-1)).toEqual({ path: '/a', method: 'GET', nav: '1' })
    expect(document.activeElement?.tagName).toBe('H1')
  })

  test('a click opens the next page also when the browser refuses to note where this one was', async () => {
    pages['/refused'] = { html: doc_('Refused', '<h1>Refused</h1>') }
    const refused = refuse()
    try {
      await navigate('/refused')
      expect([location.pathname, document.title]).toEqual(['/refused', 'Refused'])
      expect(refused).toHaveBeenCalled()
    } finally {
      refused.mockRestore()
    }
    const back = ended()
    history.back()
    await back
    expect(location.pathname).toBe('/a')
  })

  test('a guard returning false cancels before anything is fetched', async () => {
    const before = requests.length
    const off = beforeNavigate(() => false)
    const cancelled = new Promise((r) =>
      document.addEventListener('fyrqo:navigate-cancel', r, { once: true }),
    )
    ;(document.querySelector('a[href="/b"]') as HTMLAnchorElement).click()
    await cancelled
    off()
    expect(requests.length).toBe(before)
    expect(location.pathname).toBe('/a')
    expect(navigation.state.value).toBe('idle')
  })

  test('links the router must not handle are left to the browser', () => {
    const before = requests.length
    const cases = [
      '<a href="https://example.com/x">external</a>',
      '<a href="/file.pdf">file</a>',
      '<a href="/a" target="_blank">new tab</a>',
      '<a href="/a" download>download</a>',
      '<a href="/a" data-reload>reload</a>',
    ]
    for (const html of cases) {
      const wrap = document.createElement('div')
      wrap.innerHTML = html
      document.body.append(wrap)
      expect(takes(wrap.querySelector('a'))).toBe(false)
      wrap.remove()
    }
    expect(requests.length).toBe(before)
  })

  test('a link in an open shadow root reaches the router unless its host requests a reload', () => {
    const host = document.createElement('div')
    document.body.append(host)
    const anchor = document.createElement('a')
    anchor.href = '/shadow-link'
    host.attachShadow({ mode: 'open' }).append(anchor)
    let calls = 0
    const off = beforeNavigate(() => {
      calls++
      return false
    })
    try {
      anchor.dispatchEvent(
        new MouseEvent('click', { bubbles: true, composed: true, cancelable: true }),
      )
      expect(calls).toBe(1)
      host.setAttribute('data-reload', '')
      anchor.dispatchEvent(
        new MouseEvent('click', { bubbles: true, composed: true, cancelable: true }),
      )
      expect(calls).toBe(1)
    } finally {
      off()
      host.remove()
    }
  })

  test('the outlet is a defined element', () => {
    expect(customElements.get('fyrqo-outlet')).toBeDefined()
  })

  test('a link a handler on the document takes over (preventDefault) is left alone', () => {
    const before = requests.length
    const wrap = document.createElement('div')
    wrap.innerHTML = '<a href="/a">open here</a>'
    document.body.append(wrap)
    // An island's delegated handler: on the document, added after the router.
    const own = (e: Event): void => {
      if ((e.target as Element).closest('a')) e.preventDefault()
    }
    document.addEventListener('click', own)
    ;(wrap.querySelector('a') as HTMLAnchorElement).click()
    document.removeEventListener('click', own)
    wrap.remove()
    expect(requests.length).toBe(before)
  })

  test('forms: GET navigates to the query URL, POST sends the body and follows redirects', async () => {
    pages['/search'] = { html: doc_('Search', '<h1>Results</h1>') }
    document
      .querySelector('fyrqo-outlet')
      ?.insertAdjacentHTML(
        'beforeend',
        '<form id="f" action="/search"><input name="q" value="signals"><button>Go</button></form>',
      )
    let done = ended()
    submit(document.getElementById('f') as HTMLFormElement)
    await done
    expect(location.pathname + location.search).toBe('/search?q=signals')

    pages['/save'] = { html: doc_('Saved', '<h1>Saved!</h1>'), url: '/saved' }
    document
      .querySelector('fyrqo-outlet')
      ?.insertAdjacentHTML(
        'beforeend',
        '<form id="p" method="post" action="/save"><input name="title" value="Hi"><button>Save</button></form>',
      )
    const submitting: string[] = []
    const off = beforeNavigate(() => {
      submitting.push(navigation.state.value)
    })
    done = ended()
    submit(document.getElementById('p') as HTMLFormElement)
    await done
    off()
    expect(submitting).toEqual(['submitting'])
    expect(requests.at(-1)).toMatchObject({ path: '/save', method: 'POST', body: 'title=Hi' })
    expect(location.pathname).toBe('/saved')
    expect(document.querySelector('h1')?.textContent).toBe('Saved!')
  })

  test('forms: a file is sent as its name and line breaks as CRLF, by GET and by POST', async () => {
    pages['/wire'] = { html: doc_('Wire', '<h1>Wire</h1>') }
    const fields =
      '<textarea name="note">one\ntwo\r\nthree\rfour</textarea><input type="hidden" name="two\nlines" value="kept"><button name="intent" value="save">Save</button>'
    for (const method of ['get', 'post']) {
      document
        .querySelector('fyrqo-outlet')
        ?.insertAdjacentHTML(
          'beforeend',
          `<form id="wire" method="${method}" action="/wire">${fields}</form>`,
        )
      const form = document.getElementById('wire') as HTMLFormElement
      // The test DOM has no file to choose: the entry a browser makes for a chosen file. (The runtime's own
      // blob: its FormData does not know the test DOM's File. A file field left empty is a file named '',
      // which this runtime cannot make; the browser test has one.)
      const chosen = await new Response('total 20').blob()
      const data = FormData
      globalThis.FormData = class extends data {
        constructor(el?: HTMLFormElement, submitter?: HTMLElement | null) {
          super(el, submitter)
          this.append('attachment', chosen, 'invoice.txt')
        }
      }
      const done = ended()
      try {
        submit(form)
      } finally {
        globalThis.FormData = data
      }
      await done
      form.remove()
      const sent =
        'note=one%0D%0Atwo%0D%0Athree%0D%0Afour&two%0D%0Alines=kept&intent=save&attachment=invoice.txt'
      const request = requests.at(-1)
      if (method === 'get') expect(request?.path).toBe(`/wire?${sent}`)
      else expect(request).toMatchObject({ path: '/wire', method: 'POST', body: sent })
    }
  })

  test('a form answered on its own page keeps the position and the focus, unless the answer says where to look', async () => {
    const invoice = (amount: string, extra = ''): string =>
      doc_(
        'Invoice',
        `<h1>Invoice</h1>${extra}<form id="invoice" method="post" action="/invoice"><input name="customer" autofocus><input name="amount" ${amount}><button>Send</button></form>`,
      )
    pages['/invoice'] = { html: invoice('') }
    await navigate('/invoice')
    // Arriving on the page: its `autofocus` gets the focus.
    expect(document.activeElement?.getAttribute('name')).toBe('customer')
    const jumps: unknown[] = []
    const original = globalThis.scrollTo
    globalThis.scrollTo = (...to: unknown[]) => {
      jumps.push(to)
    }
    const send = async (): Promise<Element | null> => {
      const form = document.getElementById('invoice') as HTMLFormElement
      form.querySelector('button')?.focus()
      const done = ended()
      submit(form)
      await done
      return document.activeElement
    }
    const entries = history.length
    // An answer that marks nothing: the button keeps the focus, nothing scrolls, and the entry is replaced.
    pages['/invoice'] = { html: invoice('', '<p role="alert">Enter the amount in digits.</p>') }
    expect((await send())?.tagName).toBe('BUTTON')
    expect(jumps).toEqual([])
    expect(history.length).toBe(entries)
    expect(document.querySelector('[role=alert]')).not.toBeNull()
    // An answer that calls a field invalid: that field.
    pages['/invoice'] = { html: invoice('aria-invalid="true"') }
    expect((await send())?.getAttribute('name')).toBe('amount')
    // An answer with an `autofocus` the page did not have: that element.
    pages['/invoice'] = { html: invoice('', '<p id="saved" autofocus>Saved</p>') }
    expect((await send())?.id).toBe('saved')
    expect(jumps).toEqual([])
    globalThis.scrollTo = original
    await navigate('/a')
  })

  test('an address that the app gave its page itself is that of the page on screen', async () => {
    pages['/list'] = {
      html: doc_('List', '<h1>List</h1><form method="post"><button>Mark as read</button></form>'),
    }
    await navigate('/list')
    // As a filter does that keeps itself in the address.
    history.replaceState(history.state, '', '/list?unread')
    const from: string[] = []
    const off = beforeNavigate((nav) => void from.push(nav.from.search))
    const entries = history.length
    const button = document.querySelector('button')
    button?.focus()
    const done = ended()
    submit(document.querySelector('form') as HTMLFormElement)
    await done
    // Answered where it was sent: the visitor has not gone anywhere.
    expect([document.activeElement === button, history.length, location.search]).toEqual([
      true,
      entries,
      '?unread',
    ])
    await navigate('/a')
    off()
    expect(from).toEqual(['?unread', '?unread'])
  })

  test('after a redirect, afterNavigate and navigate-end report where the navigation ended', async () => {
    pages['/legacy'] = { html: doc_('Record 2', '<h1>Record 2</h1>'), url: '/records/2' }
    const seen: string[] = []
    const off = afterNavigate((nav) => seen.push(`after ${nav.to.pathname}${nav.to.hash}`))
    const done = ended()
    await navigate('/legacy#notes')
    off()
    const end = await done
    seen.push(`end ${end.detail.to.pathname}${end.detail.to.hash} ${end.detail.status}`)
    // The #hash asked for is kept when the redirect names none.
    expect(seen).toEqual(['after /records/2#notes', 'end /records/2#notes 200'])
    expect(location.pathname).toBe('/records/2')
    await navigate('/a')
  })

  test('a text/plain form (or submitter) is left to the browser', () => {
    document
      .querySelector('fyrqo-outlet')
      ?.insertAdjacentHTML(
        'beforeend',
        '<form id="t" method="post" action="/note" enctype="text/plain"><input name="a" value="1"><button>Send</button></form>' +
          '<form id="b" method="post" action="/note"><input name="a" value="1"><button formenctype="text/plain">Send</button></form>',
      )
    for (const id of ['t', 'b']) {
      const form = document.getElementById(id) as HTMLFormElement
      const event = new SubmitEvent('submit', {
        bubbles: true,
        cancelable: true,
        submitter: form.querySelector('button'),
      })
      form.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(false)
    }
  })

  test("forms: the action is read against the page's base URL, the button's own first; an unknown method is GET", async () => {
    pages['/sub/save'] = { html: doc_('Saved', '<h1>Saved</h1>') }
    pages['/sub/other'] = { html: doc_('Other', '<h1>Other</h1>') }
    const base = document.createElement('base')
    base.href = '/sub/'
    document.head.append(base)
    const forms = [
      '<form method="post" action="save"><input name="a" value="1"><button>Save</button></form>',
      '<form method="post" action="save"><input name="a" value="1"><button formaction="other">Other</button></form>',
      '<form method="put" action="save"><input name="a" value="1"><button>Put</button></form>',
    ]
    const sent: string[] = []
    for (const html of forms) {
      const outlet = document.querySelector('fyrqo-outlet')
      outlet?.insertAdjacentHTML('beforeend', html)
      const done = ended()
      submit(outlet?.querySelector('form:last-of-type') as HTMLFormElement)
      await done
      const last = requests.at(-1)
      sent.push(`${last?.method} ${last?.path}`)
    }
    base.remove()
    expect(sent).toEqual(['POST /sub/save', 'POST /sub/other', 'GET /sub/save?a=1'])
  })

  test('back/forward: popstate renders the entry, restoring its scroll', async () => {
    pages['/b'] = { html: doc_('Page B', '<h1>B</h1>') }
    await navigate('/b')
    expect(document.title).toBe('Page B')
    const done = ended()
    history.replaceState({ fyrqo: 1, fyrqoScroll: [0, 0] }, '', '/a')
    dispatchEvent(new PopStateEvent('popstate', { state: { fyrqo: 1, fyrqoScroll: [0, 0] } }))
    await done
    expect(document.title).toBe('Page A')
  })

  test('after Back the focus is on the link that was used, also where its list has other entries by then', async () => {
    const list = (items: readonly number[]): Page => ({
      html: doc_(
        'List',
        `<h1>List</h1>${items.map((i) => `<a href="/item/${i}">Item ${i}</a>`).join('')}`,
      ),
    })
    pages['/item/2'] = { html: doc_('Item', '<h1>Item</h1>') }
    for (const [items, focused] of [
      [[1, 2, 3], 'Item 2'],
      [[4, 1, 2, 3], 'Item 2'],
      // Its entry is gone: not another link, which nobody chose.
      [[1, 3], 'List'],
    ] as const) {
      pages['/list'] = list([1, 2, 3])
      await navigate('/list')
      const { state } = history
      document.querySelector<HTMLElement>('a[href="/item/2"]')?.focus()
      await navigate('/item/2')
      pages['/list'] = list(items)
      const done = ended()
      history.replaceState(state, '', '/list')
      dispatchEvent(new PopStateEvent('popstate', { state }))
      await done
      expect(document.activeElement?.textContent).toBe(focused)
    }
  })

  test('after Back further down on a page the focus is not at its start', async () => {
    const link = '<a href="/item/2">Item 2</a>'
    pages['/item/2'] = { html: doc_('Item', '<input autofocus>') }
    pages['/read'] = { html: doc_('Read', `<h1>Read</h1>${link}`) }
    for (const [clicked, focused] of [
      [false, 'BODY'],
      [true, 'A'],
    ] as const) {
      await navigate('/read')
      const { state } = history
      if (clicked) document.querySelector<HTMLElement>('a[href="/item/2"]')?.focus()
      expect(document.activeElement?.tagName).toBe(clicked ? 'A' : 'H1')
      await navigate('/item/2')
      const done = ended()
      const back = { ...state, fyrqoScroll: [0, 120] }
      history.replaceState(back, '', '/read')
      dispatchEvent(new PopStateEvent('popstate', { state: back }))
      await done
      expect([scrollY, document.activeElement?.tagName]).toEqual([120, focused])
    }
    scrollTo(0, 0)
  })

  test('a heading or a section can take the focus for as long as it has it', async () => {
    const link = '<a href="/item/2">Item 2</a>'
    pages['/item/2'] = { html: doc_('Item', `<h1>Item</h1>${link}`) }
    pages['/parts'] = { html: doc_('Parts', `<h1>Parts</h1><section id="end">${link}</section>`) }
    for (const [to, tag] of [
      ['/parts', 'H1'],
      ['/item/2', 'H1'],
      ['/parts#end', 'SECTION'],
    ] as const) {
      await navigate(to)
      const el = document.activeElement
      expect([el?.tagName, el?.hasAttribute('tabindex')]).toEqual([tag, true])
      document.querySelector<HTMLElement>('a[href="/item/2"]')?.focus()
      expect(el?.hasAttribute('tabindex')).toBe(false)
    }
  })

  test('returning to the on-screen entry cancels an earlier slow history navigation', async () => {
    pages['/older'] = { html: doc_('Older', '<h1>Older</h1>') }
    delays['/older'] = 40
    const path = location.href
    const title = document.title
    const state = history.state
    try {
      history.replaceState({ fyrqo: 1 }, '', '/older')
      dispatchEvent(new PopStateEvent('popstate', { state: history.state }))
      await Bun.sleep(5)
      history.replaceState(state, '', path)
      dispatchEvent(new PopStateEvent('popstate', { state }))
      expect(signals['/older']?.aborted).toBe(true)
      await Bun.sleep(60)
      expect(document.title).toBe(title)
      expect(location.href).toBe(path)
      expect(navigation.state.value).toBe('idle')
      expect(document.querySelector('.skeleton')).toBeNull()
    } finally {
      delete delays['/older']
      delete pages['/older']
    }
  })

  test('a refused back/forward walks back by traversal: no entry is added, no guard asked twice', async () => {
    // /a, /b, then /third: the entries know their place.
    pages['/b'] = { html: doc_('Page B', '<h1>B</h1>') }
    pages['/third'] = { html: doc_('Third', '<h1>Third</h1>') }
    await navigate('/a')
    const a: { fyrqoIndex: number } = history.state
    await navigate('/b')
    const b: { fyrqoIndex: number } = history.state
    expect(b.fyrqoIndex).toBe(a.fyrqoIndex + 1)
    await navigate('/third')
    const third: { fyrqoIndex: number } = history.state
    expect(third.fyrqoIndex).toBe(b.fyrqoIndex + 1)
    // Replacing an entry keeps its place.
    await refresh()
    expect(history.state.fyrqoIndex).toBe(third.fyrqoIndex)

    const walked: number[] = []
    const go = history.go
    history.go = (delta?: number) => {
      walked.push(delta ?? 0)
    }
    let asked = 0
    const off = beforeNavigate(() => {
      asked++
      return false
    })
    const length = history.length
    const before = requests.length
    /** What the browser does for Back/Forward: the entry is current, then `popstate`. */
    const pop = async (state: object, path: string): Promise<void> => {
      const cancelled = new Promise((r) =>
        document.addEventListener('fyrqo:navigate-cancel', r, { once: true }),
      )
      history.replaceState(state, '', path)
      dispatchEvent(new PopStateEvent('popstate', { state }))
      await cancelled
    }
    // Back by one (to /b), refused: forward by one. Back by two (to /a): forward by two.
    await pop(b, '/b')
    await pop(a, '/a')
    expect(walked).toEqual([1, 2])
    expect(asked).toBe(2)
    expect(history.length).toBe(length)
    expect(requests.length).toBe(before)
    // The walk back arrives at the page on screen: nothing starts, no guard is asked.
    history.replaceState(third, '', '/third')
    dispatchEvent(new PopStateEvent('popstate', { state: third }))
    expect(asked).toBe(2)
    expect(navigation.state.value).toBe('idle')
    off()
    history.go = go
    expect(document.querySelector('h1')?.textContent).toBe('Third')
    await navigate('/a')
  })

  test('the entry on screen keeps the reading position, except while a navigation runs', async () => {
    const position = (): unknown => history.state.fyrqoScroll
    const scrollBy = async (top: number): Promise<void> => {
      Object.defineProperty(window, 'scrollY', { value: top, configurable: true })
      // The browser's word that scrolling has ended, or (without it) a scroll and a moment of rest.
      dispatchEvent(new Event('onscrollend' in window ? 'scrollend' : 'scroll'))
      await Bun.sleep(180)
    }
    await scrollBy(660)
    expect(position()).toEqual([0, 660])
    // Back or Forward is under way (a guard is being asked): the current entry is the next page's already.
    let answer = (_v: boolean): void => {}
    const off = beforeNavigate(() => new Promise<boolean>((r) => (answer = r)))
    const cancelled = new Promise((r) =>
      document.addEventListener('fyrqo:navigate-cancel', r, { once: true }),
    )
    void navigate('/b')
    await scrollBy(1470)
    expect(position()).toEqual([0, 660])
    answer(false)
    await cancelled
    off()
    dispatchEvent(new Event('pagehide'))
    expect(position()).toEqual([0, 1470])
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true })
  })

  test('many small scrolls change the history a few times only, and the last position is kept', async () => {
    const writes = spyOn(history, 'replaceState')
    const began = Date.now()
    let top = 0
    while (Date.now() - began < 900) {
      Object.defineProperty(window, 'scrollY', { value: ++top, configurable: true })
      dispatchEvent(new Event('onscrollend' in window ? 'scrollend' : 'scroll'))
      await Bun.sleep(5)
    }
    await Bun.sleep(180)
    expect(history.state.fyrqoScroll).toEqual([0, top])
    // Safari refuses more than 100 in 10 seconds.
    expect(writes.mock.calls.length).toBeLessThanOrEqual(Math.ceil((Date.now() - began) / 150) + 1)
    writes.mockRestore()
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true })
  })

  test('the position is kept when the clock of the device is set back', async () => {
    const scrollTo = async (top: number): Promise<void> => {
      Object.defineProperty(window, 'scrollY', { value: top, configurable: true })
      dispatchEvent(new Event('onscrollend' in window ? 'scrollend' : 'scroll'))
      await Bun.sleep(180)
    }
    await scrollTo(300)
    const hourAgo = Date.now() - 3_600_000
    const clock = spyOn(Date, 'now').mockImplementation(() => hourAgo)
    try {
      await scrollTo(700)
      expect(history.state.fyrqoScroll).toEqual([0, 700])
    } finally {
      clock.mockRestore()
      await scrollTo(0)
    }
  })

  test('Back to a place the page is not tall enough for yet: the entry keeps it until the page gets there or the visitor scrolls', async () => {
    // A page 1500 px from the top at most: the browser stops a scroll to 3000 there.
    let max = 1500
    const original = globalThis.scrollTo
    const at = (top: number): void => {
      Object.defineProperty(window, 'scrollY', { value: top, configurable: true })
    }
    globalThis.scrollTo = (...to: unknown[]) => {
      const o = to[0]
      const top =
        typeof o === 'object' && o !== null && 'top' in o && typeof o.top === 'number' ? o.top : 0
      at(Math.min(top, max))
    }
    const position = (): unknown => history.state.fyrqoScroll
    // The page is watched as it grows only while a position is owed (before: for the page's whole life, so an app's
    // own resize turned into a "ResizeObserver loop" error).
    const proto = ResizeObserver.prototype
    const { observe, disconnect } = proto
    const watched: string[] = []
    proto.observe = function (
      this: ResizeObserver,
      target: Element,
      options?: ResizeObserverOptions,
    ) {
      watched.push(target.localName)
      return observe.call(this, target, options)
    }
    proto.disconnect = function (this: ResizeObserver) {
      watched.push('-')
      return disconnect.call(this)
    }
    const watching = (): boolean => watched.lastIndexOf('html') > watched.lastIndexOf('-')
    const scrolled = async (): Promise<void> => {
      dispatchEvent(new Event('onscrollend' in window ? 'scrollend' : 'scroll'))
      await Bun.sleep(180)
    }
    pages['/b'] = { html: doc_('Page B', '<h1>B</h1>') }
    await navigate('/b')
    const done = ended()
    history.replaceState({ fyrqo: 1, fyrqoScroll: [0, 3000] }, '', '/a')
    dispatchEvent(new PopStateEvent('popstate', { state: { fyrqo: 1, fyrqoScroll: [0, 3000] } }))
    await done
    expect(scrollY).toBe(1500)
    expect(watching()).toBe(true)
    // The scroll the browser cut short ends: the entry still says 3000, so a page that restores its own place
    // (and a reload) reads where the visitor was.
    await scrolled()
    expect(position()).toEqual([0, 3000])
    // The page grows and gets there: from then on the entry follows the visitor again.
    max = 4000
    at(3000)
    await scrolled()
    at(2900)
    await scrolled()
    expect(position()).toEqual([0, 2900])
    expect(watching()).toBe(false)
    // Once more, and this time the visitor scrolls before the page has grown: their place, not the one owed.
    max = 1500
    await navigate('/b')
    const back = ended()
    history.replaceState({ fyrqo: 1, fyrqoScroll: [0, 3000] }, '', '/a')
    dispatchEvent(new PopStateEvent('popstate', { state: { fyrqo: 1, fyrqoScroll: [0, 3000] } }))
    await back
    expect(scrollY).toBe(1500)
    expect(watching()).toBe(true)
    dispatchEvent(new Event('wheel'))
    expect(watching()).toBe(false)
    at(1200)
    await scrolled()
    expect(position()).toEqual([0, 1200])
    // A page with nothing owed is not watched.
    await navigate('/a')
    expect(watching()).toBe(false)
    proto.observe = observe
    proto.disconnect = disconnect
    globalThis.scrollTo = original
    at(0)
  })

  test('refresh() re-fetches the current page in place; errors render the error page', async () => {
    pages['/a'] = { html: doc_('Page A', '<h1>A, updated</h1>') }
    await refresh()
    expect(document.querySelector('h1')?.textContent).toBe('A, updated')
    const done = ended()
    await navigate('/nowhere')
    const end = await done
    expect(end.detail.status).toBe(404)
    expect(document.querySelector('h1')?.textContent).toBe('404')
  })

  test('+loading: shown in the outlet while the next page loads; put back if cancelled', async () => {
    await loadingReady // the router fetches the loading pages once idle
    await Bun.sleep(10)
    pages['/slow'] = { html: doc_('Slow', '<h1>Slow page</h1>') }
    let release = (): void => {}
    gate = new Promise((r) => {
      release = r
    })
    const done = ended()
    void navigate('/slow')
    await Bun.sleep(20)
    const seen = [
      document.documentElement.dataset.nav,
      document.querySelector('fyrqo-outlet')?.hasAttribute('data-loading'),
      document.querySelector('.skeleton')?.textContent,
      navigation.progress.value > 0,
    ]
    release()
    gate = null
    expect(seen).toEqual(['loading', true, 'Loading…', true])
    await done
    expect(document.querySelector('h1')?.textContent).toBe('Slow page')
    expect(document.querySelector('fyrqo-outlet')?.hasAttribute('data-loading')).toBe(false)
    expect(document.documentElement.dataset.nav).toBeUndefined()
  })

  test('+loading: it speaks the language of the page on screen, or its own where that has no other text', async () => {
    const root = document.documentElement
    for (const [lang, text] of [
      ['es', 'Cargando…'],
      ['fr', 'Loading…'],
    ] as const) {
      root.lang = lang
      const { promise, resolve } = Promise.withResolvers<void>()
      gate = promise
      const done = ended()
      void navigate('/slow')
      await Bun.sleep(20)
      const said = document.querySelector('.skeleton')?.textContent
      resolve()
      gate = null
      await done
      expect([lang, said, root.lang]).toEqual([lang, text, 'en'])
    }
  })

  test('+loading: nothing leaves the page while a guard is asked; it shows once the guard agrees', async () => {
    const outlet = document.querySelector('fyrqo-outlet') as Element
    const heading = outlet.querySelector('h1')
    let allow = (_v: boolean): void => {}
    const off = beforeNavigate(() => new Promise<boolean>((r) => (allow = r)))
    const cancelled = new Promise((r) =>
      document.addEventListener('fyrqo:navigate-cancel', r, { once: true }),
    )
    void navigate('/a')
    await Bun.sleep(20)
    // Long after `showAfter` (0 here): progress shows, and the page is still the one the guard protects.
    expect(document.documentElement.dataset.nav).toBe('loading')
    expect(document.querySelector('.skeleton')).toBeNull()
    expect(outlet.querySelector('h1')).toBe(heading)
    allow(false)
    await cancelled
    expect(outlet.querySelector('h1')).toBe(heading)
    expect(outlet.hasAttribute('data-loading')).toBe(false)
    expect(document.documentElement.dataset.nav).toBeUndefined()

    // The guard agrees: from then on the skeleton may take the page's place.
    let release = (): void => {}
    gate = new Promise((r) => {
      release = r
    })
    const done = ended()
    void navigate('/a')
    await Bun.sleep(20)
    expect(document.querySelector('.skeleton')).toBeNull()
    allow(true)
    await Bun.sleep(20)
    expect(document.querySelector('.skeleton')?.textContent).toBe('Loading…')
    release()
    gate = null
    await done
    off()
    expect(document.querySelector('.skeleton')).toBeNull()
    expect(document.querySelector('h1')?.textContent).toBe('A, updated')
    await navigate('/slow')
  })

  test('+loading: the page under it stays in place, connected, and is there as it was when the navigation fails', async () => {
    const outlet = document.querySelector('fyrqo-outlet') as Element
    outlet.innerHTML = '<h1>Editor</h1><input name="draft">'
    const heading = outlet.querySelector('h1')
    const input = outlet.querySelector('input') as HTMLInputElement
    input.value = 'unsent'
    let release = (): void => {}
    gate = new Promise((r) => {
      release = r
    })
    const failed = new Promise<void>((r) =>
      document.addEventListener(
        'fyrqo:navigate-error',
        (e) => {
          e.preventDefault()
          r()
        },
        { once: true },
      ),
    )
    void navigate('/late-boom')
    await Bun.sleep(20)
    // The skeleton is what shows (the only thing in the outlet's slot); the page under it was not taken out.
    const during = [
      document.querySelector('.skeleton')?.textContent,
      outlet.shadowRoot?.innerHTML,
      heading?.isConnected,
      input.isConnected,
    ]
    release()
    gate = null
    await failed
    expect(during).toEqual(['Loading…', '<slot name="fyrqo-loading"></slot>', true, true])
    expect([...outlet.children]).toEqual([heading, input] as Element[])
    expect(input.value).toBe('unsent')
    expect(outlet.shadowRoot?.innerHTML).toBe('<slot></slot>')
    expect(outlet.hasAttribute('data-loading')).toBe(false)
  })

  test('+loading: on arrival, the page under it is morphed into the next one: what both have stays', async () => {
    const outlet = document.querySelector('fyrqo-outlet') as Element
    outlet.innerHTML = '<h1>Editor</h1><p id="kept">kept</p>'
    const kept = outlet.querySelector('#kept')
    pages['/next'] = { html: doc_('Next', '<h1>Next</h1><p id="kept">kept</p>') }
    let release = (): void => {}
    gate = new Promise((r) => {
      release = r
    })
    const done = ended()
    void navigate('/next')
    await Bun.sleep(20)
    expect(document.querySelector('.skeleton')).not.toBeNull()
    release()
    gate = null
    await done
    expect(outlet.querySelector('#kept')).toBe(kept)
    expect(document.querySelector('.skeleton')).toBeNull()
    expect(outlet.querySelector('h1')?.textContent).toBe('Next')
  })

  test('prefetch on hover: the click reuses the prefetched page', async () => {
    pages['/b'] = { html: doc_('Page B', '<h1>B again</h1>') }
    const link = document.querySelector('a[href="/b"]') as HTMLAnchorElement
    const before = requests.length
    link.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }))
    await Bun.sleep(90)
    expect(requests.length).toBe(before + 1)
    link.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })) // still fresh: no refetch
    await Bun.sleep(90)
    const done = ended()
    link.click()
    await done
    expect(requests.length).toBe(before + 1)
    expect(document.querySelector('h1')?.textContent).toBe('B again')
  })

  test('a link that is clicked as soon as it is pointed at is asked for once', async () => {
    pages['/quick'] = { html: doc_('Quick', '<h1>Quick</h1>') }
    document
      .querySelector('fyrqo-outlet')
      ?.insertAdjacentHTML('beforeend', '<a id="to-quick" href="/quick">Quick</a>')
    const link = document.getElementById('to-quick') as HTMLAnchorElement
    const point = async (): Promise<void> => {
      link.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }))
      await Bun.sleep(90)
    }
    delays['/quick'] = 150
    const done = ended()
    link.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }))
    link.click()
    // Pointed at again while its page is on its way, and once that is the page on screen.
    await point()
    await done
    delete delays['/quick']
    document.querySelector('fyrqo-outlet')?.append(link)
    await point()
    expect(requests.filter((r) => r.path === '/quick').length).toBe(1)
  })

  test('a prefetched no-store page is not reused: the click fetches it again', async () => {
    pages['/fresh'] = { html: doc_('Fresh', '<h1>Fresh 1</h1>'), cacheControl: 'private, no-store' }
    document
      .querySelector('fyrqo-outlet')
      ?.insertAdjacentHTML('beforeend', '<a id="to-fresh" href="/fresh">Fresh</a>')
    const fetches = () => requests.filter((r) => r.path === '/fresh').length
    document
      .getElementById('to-fresh')
      ?.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }))
    await Bun.sleep(90)
    expect(fetches()).toBe(1)
    pages['/fresh'] = { html: doc_('Fresh', '<h1>Fresh 2</h1>'), cacheControl: 'no-store' }
    const done = ended()
    ;(document.getElementById('to-fresh') as HTMLAnchorElement).click()
    await done
    expect(fetches()).toBe(2)
    expect(document.querySelector('h1')?.textContent).toBe('Fresh 2')
  })

  test('a form post drops prefetched pages: they may belong to the session before it', async () => {
    pages['/c'] = { html: doc_('Page C', '<h1>C as before</h1>') }
    pages['/login'] = { html: doc_('Signed in', '<h1>Hi</h1><a href="/c">C</a>'), url: '/home' }
    const outlet = document.querySelector('fyrqo-outlet') as HTMLElement
    outlet.insertAdjacentHTML(
      'beforeend',
      '<a id="to-c" href="/c">C</a><form id="login" method="post" action="/login"><input name="u" value="ada"><button>In</button></form>',
    )
    const fetchesOfC = () => requests.filter((r) => r.path === '/c').length
    document.getElementById('to-c')?.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }))
    await Bun.sleep(90)
    expect(fetchesOfC()).toBe(1)
    let done = ended()
    submit(document.getElementById('login') as HTMLFormElement)
    await done
    pages['/c'] = { html: doc_('Page C', '<h1>C signed in</h1>') }
    done = ended()
    ;(document.querySelector('a[href="/c"]') as HTMLAnchorElement).click()
    await done
    expect(fetchesOfC()).toBe(2)
    expect(document.querySelector('h1')?.textContent).toBe('C signed in')
  })

  test('a page fetched ahead of a change, or while a form is on its way, is asked for again', async () => {
    const fetches = () => requests.filter((r) => r.path === '/votes').length
    const point = async (): Promise<void> => {
      document
        .querySelector('a[href="/votes"]')
        ?.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }))
      await Bun.sleep(90)
    }
    const link = '<h1>Home</h1><a href="/votes">Votes</a>'
    const vote = `${link}<form method="post" action="/vote"><input name="for" value="ada"></form>`
    pages['/home'] = { html: doc_('Home', vote) }
    pages['/vote'] = { html: doc_('Home', vote) }
    let votes = 0
    const changes: (() => unknown)[] = [
      () => dropPrefetched(),
      () => refresh(),
      async () => {
        // The page is fetched ahead once the form is sent, and answered before the server has the vote.
        delays['/vote'] = 150
        const done = ended()
        submit(document.querySelector('form') as HTMLFormElement)
        await point()
        await done
        delete delays['/vote']
      },
    ]
    for (const change of changes) {
      await navigate('/home')
      pages['/votes'] = { html: doc_('Votes', `<h1>${votes} votes</h1>`) }
      const before = fetches()
      await point()
      expect(fetches()).toBe(before + 1)
      await change()
      pages['/votes'] = { html: doc_('Votes', `<h1>${++votes} votes</h1>`) }
      const done = ended()
      ;(document.querySelector('a[href="/votes"]') as HTMLAnchorElement).click()
      await done
      expect(document.querySelector('h1')?.textContent).toBe(`${votes} votes`)
    }
  })

  test('popovers get a history entry while open', () => {
    const menu = document.createElement('nav')
    menu.setAttribute('popover', '')
    document.body.append(menu)
    const length = history.length
    menu.dispatchEvent(Object.assign(new Event('toggle'), { newState: 'open' }))
    expect(history.length).toBe(length + 1)
    expect((history.state as { fyrqoLayer?: number }).fyrqoLayer).toBe(1)
    menu.dispatchEvent(Object.assign(new Event('toggle'), { newState: 'closed' }))
    menu.remove()
  })

  /**
   * happy-dom does not walk history the way a browser does (a moment later, then `popstate`). So the steps the
   * router and the layers ask for are caught here instead of made, and a test lets one arrive when it chooses,
   * as a browser would: the entry stepped to is the current one, then `popstate` with its state. The traversal
   * and its timing are faked; what the router writes to history before and after it is the router's own.
   * (The entry on top is rewritten instead of left, so only the entries added from there on are counted.)
   */
  const steps = (): {
    asked: number[]
    arrive: (state: object, path: string) => void
    restore: () => void
  } => {
    const { back, go } = history
    const asked: number[] = []
    history.back = () => {
      asked.push(-1)
    }
    history.go = (delta = 0) => {
      asked.push(delta)
    }
    return {
      asked,
      arrive(state, path) {
        history.replaceState(state, '', path)
        dispatchEvent(new PopStateEvent('popstate', { state }))
      },
      restore() {
        history.back = back
        history.go = go
      },
    }
  }
  /** The turn after the next frame, in which the entry of a closed overlay is looked at. */
  const settled = (): Promise<unknown> =>
    new Promise((done) => requestAnimationFrame(() => setTimeout(done)))
  /** The page has answered in full, and the router has had its turn with the answer. */
  const answered = async (path: string): Promise<void> => {
    await read[path]
    await Bun.sleep(20)
  }
  interface Entry {
    fyrqoIndex: number
    fyrqoLayer?: number
  }

  test('a page that arrives while a closed overlay steps back waits for the step: one entry, on the page it was chosen on', async () => {
    pages['/chosen'] = { html: doc_('Chosen', '<h1>Chosen</h1>') }
    await navigate('/a')
    const page: Entry = history.state
    const history_ = steps()
    let closed = 0
    const release = historyLayer(() => closed++)
    const layer: Entry = history.state
    expect(layer.fyrqoLayer).toBe(1)
    // The menu closes on the click that follows the link: its step back is asked for with the next frame, and on its way.
    release()
    await settled()
    expect(history_.asked).toEqual([-1])
    const done = ended()
    void navigate('/chosen')
    await answered('/chosen')
    // The step has not arrived. Written now, the page's entry would be the one the step walks out of: nothing
    // is written, and nothing has changed on screen.
    expect([location.pathname, document.title, navigation.state.value]).toEqual([
      '/a',
      'Page A',
      'loading',
    ])
    expect(history.state).toEqual(layer)
    const entries = history.length
    history_.arrive(page, '/a')
    await done
    history_.restore()
    expect([location.pathname, document.title]).toEqual(['/chosen', 'Chosen'])
    // Its own entry, one further than the page's: added, where the overlay's used to be replaced.
    expect(history.length).toBe(entries + 1)
    const now: Entry = history.state
    expect([now.fyrqoIndex, now.fyrqoLayer]).toEqual([page.fyrqoIndex + 1, undefined])
    // No step of the router's own, and the overlay was not closed a second time.
    expect(history_.asked).toEqual([-1])
    expect(closed).toBe(0)
  })

  test('overlays still open when the page arrives are closed and their entries stepped over at once, before the page gets its own', async () => {
    await navigate('/a')
    const page: Entry = history.state
    const history_ = steps()
    const closed: string[] = []
    historyLayer(() => closed.push('drawer'))
    historyLayer(() => closed.push('menu'))
    const menu: Entry = history.state
    expect(menu.fyrqoLayer).toBe(2)
    const done = ended()
    void navigate('/chosen')
    await answered('/chosen')
    // The menu and the drawer under it are closed, and both entries left in one step.
    expect(closed).toEqual(['menu', 'drawer'])
    expect(history_.asked).toEqual([-2])
    expect([location.pathname, history.state]).toEqual(['/a', menu])
    const entries = history.length
    history_.arrive(page, '/a')
    await done
    history_.restore()
    expect(location.pathname).toBe('/chosen')
    expect(history.length).toBe(entries + 1)
    const now: Entry = history.state
    expect([now.fyrqoIndex, now.fyrqoLayer]).toEqual([page.fyrqoIndex + 1, undefined])
  })

  test('a menu that closed inside a drawer left open: its step is waited for, then the drawer is closed and stepped over', async () => {
    await navigate('/a')
    const page: Entry = history.state
    const history_ = steps()
    const closed: string[] = []
    historyLayer(() => closed.push('drawer'))
    const drawer: Entry = history.state
    const release = historyLayer(() => closed.push('menu'))
    release()
    await settled()
    expect(history_.asked).toEqual([-1])
    const done = ended()
    void navigate('/chosen')
    await answered('/chosen')
    // Nothing is closed or asked for while the menu's step is on its way.
    expect([closed, history_.asked]).toEqual([[], [-1]])
    history_.arrive(drawer, '/a')
    await Bun.sleep(40)
    // On the drawer's entry now: the drawer is closed, and its entry left.
    expect([closed, history_.asked, location.pathname]).toEqual([['drawer'], [-1, -1], '/a'])
    history_.arrive(page, '/a')
    await done
    history_.restore()
    const now: Entry = history.state
    expect([location.pathname, now.fyrqoIndex, now.fyrqoLayer]).toEqual([
      '/chosen',
      page.fyrqoIndex + 1,
      undefined,
    ])
  })

  test("refresh() with an overlay open replaces the entry of the page, not the overlay's", async () => {
    await navigate('/a')
    const page: Entry = history.state
    const history_ = steps()
    let closed = 0
    historyLayer(() => closed++)
    const done = ended()
    void refresh()
    await answered('/a')
    expect([closed, history_.asked]).toEqual([1, [-1]])
    const entries = history.length
    history_.arrive(page, '/a')
    await done
    history_.restore()
    // The page's own entry, in its place: nothing was added.
    const now: Entry = history.state
    expect([history.length, now.fyrqoIndex, now.fyrqoLayer]).toEqual([entries, page.fyrqoIndex, 0])
  })

  test("a page put in the place of a closed menu's entry has its own address after Back past the entry under it", async () => {
    pages['/chosen'] = { html: doc_('Chosen', '<h1>Chosen</h1>') }
    await navigate('/a')
    const page: Entry = history.state
    const close = historyLayer(() => {})
    // With a filter chosen in it, the page stays on the menu's entry.
    history.replaceState(history.state, '', '/a?sort=name')
    close()
    await settled()
    await navigate('/chosen', { replace: true })
    const history_ = steps()
    history_.arrive(page, '/a')
    history_.restore()
    expect([location.pathname + location.search, history_.asked]).toEqual(['/chosen', [-1]])
  })

  test('after Back the focus is on the link that was used, also where the entry of a closed menu stayed', async () => {
    pages['/list'] = { html: doc_('List', '<h1>List</h1><a href="/item/2">Item 2</a>') }
    pages['/item/2'] = { html: doc_('Item', '<h1>Item</h1>') }
    await navigate('/list')
    const close = historyLayer(() => {})
    // With a filter chosen in it, the page stays on the menu's entry.
    history.replaceState(history.state, '', '/list?sort=name')
    close()
    await settled()
    const { state } = history
    expect(state.fyrqoLayer).toBe(1)
    document.querySelector<HTMLElement>('a[href="/item/2"]')?.focus()
    await navigate('/item/2')
    const done = ended()
    history.replaceState(state, '', '/list?sort=name')
    dispatchEvent(new PopStateEvent('popstate', { state }))
    await done
    expect(document.activeElement?.textContent).toBe('Item 2')
  })

  test('Back closes an overlay and nothing else, also when the app gave the page another address before', async () => {
    await navigate('/a')
    // As `searchParam()` writes it: the router is not told.
    history.replaceState(history.state, '', '/a?sort=name')
    const page: Entry = history.state
    let closed = 0
    historyLayer(() => closed++)
    let guards = 0
    const off = beforeNavigate(() => void guards++)
    const before = requests.length
    history.replaceState(page, '')
    dispatchEvent(new PopStateEvent('popstate', { state: page }))
    await Bun.sleep(20)
    off()
    expect([closed, guards, requests.length - before]).toEqual([1, 0, 0])
    expect([location.search, navigation.state.value]).toEqual(['?sort=name', 'idle'])
  })

  test('a newer navigation started while one waits for the step wins: only it gets an entry', async () => {
    pages['/other'] = { html: doc_('Other', '<h1>Other</h1>') }
    await navigate('/a')
    const page: Entry = history.state
    const history_ = steps()
    historyLayer(() => {})()
    const first = navigate('/chosen')
    await answered('/chosen')
    const done = ended()
    const second = navigate('/other')
    await answered('/other')
    const entries = history.length
    history_.arrive(page, '/a')
    await done
    await Promise.all([first, second])
    history_.restore()
    expect([location.pathname, document.title]).toEqual(['/other', 'Other'])
    expect(history.length).toBe(entries + 1)
    expect(navigation.state.value).toBe('idle')
  })

  test('a step the browser never delivers ends the wait: the page arrives, and the next navigation does not wait', async () => {
    pages['/other'] = { html: doc_('Other', '<h1>Other</h1>') }
    pages['/chosen'] = { html: doc_('Chosen', '<h1>Chosen</h1>') }
    await navigate('/a')
    const history_ = steps()
    // An overlay that closed on the click, and one still open when the page arrives.
    historyLayer(() => {})()
    await settled()
    let closed = 0
    historyLayer(() => closed++)
    const entries = history.length
    const done = ended()
    void navigate('/chosen')
    await answered('/chosen')
    expect([location.pathname, navigation.state.value]).toEqual(['/a', 'loading'])
    // No step arrives. The wait ends by itself, the overlay left open is closed, and the page gets an entry.
    await done
    expect([location.pathname, document.title, navigation.state.value]).toEqual([
      '/chosen',
      'Chosen',
      'idle',
    ])
    expect(history.length).toBe(entries + 1)
    expect(closed).toBe(1)
    expect(shared.stepping).toBe(0)
    // Nothing is left that the next navigation would wait for.
    const started = performance.now()
    await navigate('/other')
    expect(performance.now() - started).toBeLessThan(NAV_STEP_TIMEOUT / 2)
    expect(location.pathname).toBe('/other')
    history_.restore()
  })

  test('after Back or Forward nothing is stepped: an overlay opened meanwhile is closed on the entry arrived at', async () => {
    await navigate('/chosen')
    const history_ = steps()
    let release = (): void => {}
    gate = new Promise((r) => {
      release = r
    })
    // Back to /a: the entry is current, its page on its way.
    const done = ended()
    const a = { fyrqo: 1, fyrqoIndex: 0 }
    history.replaceState(a, '', '/a')
    dispatchEvent(new PopStateEvent('popstate', { state: a }))
    let closed = 0
    historyLayer(() => closed++)
    release()
    gate = null
    await done
    history_.restore()
    expect([location.pathname, document.title, closed]).toEqual(['/a', 'Page A', 1])
    expect(history_.asked).toEqual([])
    // Left for the next test as a page's own entry.
    history.replaceState({ fyrqo: 1, fyrqoIndex: 0 }, '')
  })

  test("a link to a place on the page chosen in an overlay: the overlay closes, and the place gets its entry once the overlay's is left", async () => {
    await navigate('/a')
    const page: Entry = history.state
    const history_ = steps()
    const assigned: string[] = []
    const original = location.assign
    Object.defineProperty(location, 'assign', {
      value: (u: string | URL) => assigned.push(String(u)),
      configurable: true,
    })
    const place = document.createElement('a')
    place.href = '#place'
    document.body.append(place)
    const choose = (): boolean => {
      const click = new MouseEvent('click', { bubbles: true, cancelable: true })
      place.dispatchEvent(click)
      return click.defaultPrevented
    }
    // No overlay: the browser's own business, as before (stopped here only so that happy-dom stays put).
    const own = (e: Event): void => {
      if (!e.defaultPrevented) Reflect.set(window, 'leftToBrowser', true)
      e.preventDefault()
    }
    addEventListener('click', own)
    choose()
    expect(Reflect.get(window, 'leftToBrowser')).toBe(true)
    removeEventListener('click', own)
    expect([history_.asked, assigned]).toEqual([[], []])

    let closed = 0
    historyLayer(() => closed++)
    expect(choose()).toBe(true)
    await settled()
    await Bun.sleep(1)
    expect([closed, history_.asked, assigned]).toEqual([1, [-1], []])
    history_.arrive(page, '/a')
    // Not from inside the step's `popstate`: in a turn of its own.
    expect(assigned).toEqual([])
    await Bun.sleep(5)
    expect(assigned).toEqual([`${location.origin}/a#place`])

    // An overlay that closed on the click and is stepping back: the place waits for that step.
    historyLayer(() => closed++)()
    expect(choose()).toBe(true)
    await settled()
    await Bun.sleep(1)
    expect([closed, history_.asked, assigned.length]).toEqual([1, [-1, -1], 1])
    history_.arrive(page, '/a')
    await Bun.sleep(5)
    expect(assigned.length).toBe(2)
    Object.defineProperty(location, 'assign', { value: original, configurable: true })
    history_.restore()
    place.remove()
    expect(shared.stepping).toBe(0)
  })

  test('network errors: the error event can take over; otherwise a full page load', async () => {
    const failed = new Promise<CustomEvent>((r) =>
      document.addEventListener(
        'fyrqo:navigate-error',
        (e) => {
          e.preventDefault() // handled: no fallback page load
          r(e as CustomEvent)
        },
        { once: true },
      ),
    )
    void navigate('/boom')
    const e = await failed
    expect(String(e.detail.error)).toContain('network down')
    expect(String(navigation.error.value)).toContain('network down')
    expect(navigation.state.value).toBe('idle')
  })

  test('a new build or a non-HTML response loads the page normally', async () => {
    const assigned: string[] = []
    const original = location.assign
    Object.defineProperty(location, 'assign', {
      value: (u: string) => assigned.push(u),
      configurable: true,
    })
    pages['/new'] = { html: doc_('New', '<h1>new</h1>').replace('"build":"b1"', '"build":"b2"') }
    pages['/data'] = { html: '{}', type: 'application/json' }
    await navigate('/new')
    await navigate('/data')
    // It can be a file, which leaves this page on screen: nothing is on its way then.
    expect(navigation.state.value).toBe('idle')
    Object.defineProperty(location, 'assign', { value: original, configurable: true })
    expect(assigned.map((u) => new URL(u).pathname)).toEqual(['/new', '/data'])
  })

  test('a file that a link leads to is not read here: the browser asks for it, now and the next time', async () => {
    const assigned: string[] = []
    const assign = spyOn(location, 'assign').mockImplementation((to) => {
      assigned.push(new URL(to, location.href).pathname)
    })
    pages['/report'] = { html: 'a;b', type: 'text/csv' }
    // A page to keep is a file as well.
    pages['/copy'] = { html: doc_('Copy', '<h1>Copy</h1>'), disposition: 'attachment' }
    const seen: string[] = []
    const heard = (e: Event): void => void seen.push(e.type)
    const events = ['start', 'cancel', 'end', 'error'].map((name) => `fyrqo:navigate-${name}`)
    for (const name of events) document.addEventListener(name, heard)
    const outlet = document.querySelector('fyrqo-outlet')
    const count = (path: string) => requests.filter((r) => r.path === path).length
    try {
      for (const path of ['/report', '/copy']) {
        outlet?.insertAdjacentHTML('beforeend', `<a href="${path}">File</a>`)
        const link = outlet?.querySelector<HTMLAnchorElement>(`a[href="${path}"]`)
        const point = async (): Promise<void> => {
          link?.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }))
          await Bun.sleep(90)
        }
        // Fetched ahead, it stops at its first bytes, and is not asked for ahead again.
        await point()
        expect([count(path), signals[path]?.aborted]).toEqual([1, true])
        await point()
        expect(count(path)).toBe(1)
        await navigate(path)
        expect([count(path), signals[path]?.aborted]).toEqual([2, true])
        expect(navigation.state.value).toBe('idle')
        expect(takes(link)).toBe(false)
      }
      expect(assigned).toEqual(['/report', '/copy'])
      expect(seen).toEqual([...events.slice(0, 2), ...events.slice(0, 2)])
    } finally {
      for (const name of events) document.removeEventListener(name, heard)
      assign.mockRestore()
      await navigate('/a')
    }
  })

  test('the progress shows on until the page that the browser loads is there', async () => {
    const assigned: string[] = []
    const assign = spyOn(location, 'assign').mockImplementation((url) => {
      assigned.push(new URL(url).pathname)
    })
    /** What waits for as long as a page may take. */
    const waiting = new Map<unknown, () => void>()
    const [set, clear] = [globalThis.setTimeout, globalThis.clearTimeout]
    const timers = [
      spyOn(globalThis, 'setTimeout').mockImplementation(
        Object.assign((run: () => void, ms?: number, ...rest: unknown[]) => {
          const id = set(run, ms, ...rest)
          if (ms === NAV_FETCH_TIMEOUT) waiting.set(id, run)
          return id
        }, set),
      ),
      spyOn(globalThis, 'clearTimeout').mockImplementation((id) => {
        waiting.delete(id)
        clear(Number(id))
      }),
    ]
    const shown = () => [navigation.state.value, document.documentElement.dataset.nav]
    pages['/new'] = { html: doc_('New', '<h1>new</h1>').replace('"build":"b1"', '"build":"b2"') }
    try {
      for (const path of ['/boom', '/new']) {
        await navigate(path)
        await Bun.sleep(5)
        expect([assigned.pop(), ...shown()]).toEqual([path, 'loading', 'loading'])
        // Back at this page, as the browser kept it.
        dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
        expect(shown()).toEqual(['idle', undefined])
      }
      // What came was a file, and this page stayed.
      await navigate('/boom')
      await Bun.sleep(5)
      expect(shown()).toEqual(['loading', 'loading'])
      for (const end of waiting.values()) end()
      expect(shown()).toEqual(['idle', undefined])
      // The next navigation has a progress of its own.
      await navigate('/boom')
      expect(waiting.size).toBe(1)
      await navigate('/a')
      expect([waiting.size, ...shown()]).toEqual([0, 'idle', undefined])
    } finally {
      for (const spy of [assign, ...timers]) spy.mockRestore()
    }
  })

  test('the page of the open address is loaded again, not scrolled to, whatever its fragment', async () => {
    const calls: string[] = []
    const assign = spyOn(location, 'assign').mockImplementation((url) => {
      calls.push(`assign ${new URL(url).pathname}`)
    })
    const reload = spyOn(location, 'reload').mockImplementation(() => {
      calls.push(`reload ${location.pathname}${location.hash}`)
    })
    const asked = (path: string): number => requests.filter((r) => r.path === path).length
    try {
      pages['/place'] = {
        html: doc_('Place', '<h1>Place</h1>').replace('"build":"b1"', '"build":"b2"'),
      }
      for (const path of ['/place', '/boom']) {
        const before = asked(path)
        // A browser moves to the entry first, and tells of a step to a fragment as of any other.
        const back = { fyrqo: 1, fyrqoIndex: 0, fyrqoScroll: [0, 120] }
        history.replaceState(back, '', `${path}#here`)
        dispatchEvent(new PopStateEvent('popstate', { state: back }))
        while (!calls.length) await Bun.sleep(1)
        expect(calls.splice(0)).toEqual([`reload ${path}#here`])
        expect(asked(path)).toBe(before + 1)
        // The entry keeps its reading position for the page that is loaded.
        expect(history.state).toEqual(back)
        // `refresh()`, and a call to another place of the page.
        for (const hash of ['#here', '#there']) {
          await navigate(path + hash, { replace: true })
          expect(calls.splice(0)).toEqual([`reload ${path}${hash}`])
        }
        await navigate(`${path}?page=2#here`)
        expect(calls.splice(0)).toEqual([`assign ${path}`])
      }
    } finally {
      assign.mockRestore()
      reload.mockRestore()
      history.replaceState({ fyrqo: 1, fyrqoIndex: 0 }, '', '/a')
    }
  })

  test('a form has the time it needs: only pages that are asked for are given up', async () => {
    pages['/upload'] = { html: doc_('Sent', '<h1>Sent</h1>') }
    const prior = globalThis.setTimeout
    const limits: string[] = []
    let asking = ''
    Object.defineProperty(globalThis, 'setTimeout', {
      configurable: true,
      writable: true,
      value: (run: () => void, ms: number, ...rest: unknown[]) => {
        if (ms === NAV_FETCH_TIMEOUT) limits.push(asking)
        return prior(run, ms, ...rest)
      },
    })
    try {
      for (const type of ['multipart/form-data', 'application/x-www-form-urlencoded']) {
        asking = type
        document.body.innerHTML = `<form method="post" action="/upload" enctype="${type}"><input name="a" value="b"></form>`
        const form = document.querySelector('form')
        if (form) submit(form)
        await ended()
        expect(document.querySelector('h1')?.textContent).toBe('Sent')
      }
      asking = 'page'
      await navigate('/a')
      expect([...new Set(limits)]).toEqual(['page'])
    } finally {
      globalThis.setTimeout = prior
    }
  })

  test('a form that gets no answer stays, says so, and is the same request when it is sent again', async () => {
    const page = doc_(
      'Order',
      '<form method="post" action="/order" enctype="multipart/form-data"><input name="item" value="lamp"><input type="file" name="note"><button>Order</button></form>',
    )
    pages['/order'] = { html: page }
    await navigate('/order')
    const form = document.querySelector('form')
    const item = document.querySelector<HTMLInputElement>('[name=item]')
    if (!form || !item) throw new Error('no form')
    const errors: string[] = []
    const heard = (e: Event): void => void errors.push(String((e as CustomEvent).detail.error))
    document.addEventListener('fyrqo:navigate-error', heard)
    // A page over plain http, on an address of the local network, has no `crypto.randomUUID`.
    const uuid = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(crypto), 'randomUUID')
    Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true })
    /** Sends the form, and gives its request once the router is done with it. */
    const send = async () => {
      submit(form)
      // Sent again, it says nothing until this one fails as well.
      expect(form.hasAttribute('data-nav-error')).toBe(false)
      while (navigation.state.value !== 'idle') await Bun.sleep(1)
      await Bun.sleep(1)
      return requests.at(-1)
    }
    try {
      down.add('/order')
      const first = await send()
      expect(document.querySelector('form')).toBe(form)
      expect(form.hasAttribute('data-nav-error')).toBe(true)
      expect(navigation.error.value).toBeInstanceOf(TypeError)
      // The same key and the same bytes, the boundary between the fields included.
      expect(first?.key).toMatch(/^"\d+(-\d+){3}"$/)
      expect(await send()).toEqual(first)
      // Something else is another order.
      item.value = 'chair'
      const other = await send()
      expect(other?.body).toContain('chair')
      expect(other?.key).not.toBe(first?.key)
      // So is another file, an empty one too. (Each press makes the empty file for none chosen anew.)
      const { FormData } = globalThis
      const keys: unknown[] = []
      for (const [name, lastModified] of [
        ['a.txt', 1],
        ['a.txt', 1],
        ['b.txt', 1],
        ['', 1],
        ['', 2],
      ] as const) {
        globalThis.FormData = class extends FormData {
          constructor(form?: HTMLFormElement, submitter?: HTMLElement | null) {
            super(form, submitter)
            this.set('note', new File([], name, { lastModified }))
          }
        }
        keys.push((await send())?.key)
        globalThis.FormData = FormData
      }
      expect(keys.map((key) => keys.indexOf(key))).toEqual([0, 0, 2, 3, 3])
      const last = requests.at(-1)
      down.delete('/order')
      // The first one still runs, a proxy answers for the server, the server has too much to do.
      for (const [status, type, retryAfter] of [
        [409, 'text/plain', '1'],
        [502, 'text/html', undefined],
        [429, 'application/json', '30'],
      ] as const) {
        pages['/order'] = { html: 'not now', status, type, ...(retryAfter ? { retryAfter } : {}) }
        expect(await send()).toEqual(last)
        expect([document.querySelector('form'), form.hasAttribute('data-nav-error')]).toEqual([
          form,
          true,
        ])
        expect(errors.at(-1)).toBe(`Error: HTTP ${status}`)
      }
      // So is one that breaks after its first bytes, whatever it was to be.
      for (const type of ['text/html', 'application/json']) {
        pages['/order'] = { html: '{"order":', type, cut: true }
        expect(await send()).toEqual(last)
        expect(form.hasAttribute('data-nav-error')).toBe(true)
        expect(errors.at(-1)).toBe('TypeError: network down')
      }
      // The page may be loaded again meanwhile: that does not answer the form.
      pages['/order'] = { html: page }
      await refresh()
      expect([
        document.querySelector('form') === form,
        form.hasAttribute('data-nav-error'),
      ]).toEqual([true, true])
      // An answer ends it, also one that calls a field wrong: the next one is an order of its own.
      pages['/order'] = { html: page, status: 422 }
      expect(await send()).toEqual(last)
      expect(document.querySelector('form')).toBe(form)
      expect(form.hasAttribute('data-nav-error')).toBe(false)
      item.value = 'chair'
      const next = await send()
      expect(next?.body).toContain('chair')
      expect(next?.key).not.toBe(last?.key)
    } finally {
      down.delete('/order')
      if (uuid) Object.defineProperty(crypto, 'randomUUID', uuid)
      document.removeEventListener('fyrqo:navigate-error', heard)
      await navigate('/a')
    }
  })

  test('a page that cannot be put in is loaded by its own address, also the one after a form', async () => {
    pages['/half'] = { html: doc_('Half', '<h1>Half</h1><script>1</script>') }
    pages['/half-order'] = { ...pages['/half'], url: '/half' }
    const calls: string[] = []
    const assign = spyOn(location, 'assign').mockImplementation(() => {})
    const reload = spyOn(location, 'reload').mockImplementation(() => {
      calls.push(location.pathname)
    })
    const refused = spyOn(Range.prototype, 'createContextualFragment').mockImplementation(() => {
      throw new TypeError('refused')
    })
    // An app that shows its own message for a failed navigation has a whole page for it: not here.
    const own = (e: Event): void => e.preventDefault()
    document.addEventListener('fyrqo:navigate-error', own)
    try {
      await navigate('/half')
      expect(calls.splice(0)).toEqual(['/half'])
      document.body.innerHTML =
        '<form method="post" action="/half-order"><button>Order</button></form>'
      const form = document.querySelector('form')
      if (form) submit(form)
      while (!calls.length) await Bun.sleep(1)
      // The page the form led to, by GET: the order is not sent again.
      expect(calls.splice(0)).toEqual(['/half'])
      // It was answered, so nothing says that it was not sent.
      await Bun.sleep(1)
      expect(form?.hasAttribute('data-nav-error')).toBe(false)
      expect(requests.filter((r) => r.path === '/half-order')).toHaveLength(1)
      expect(assign).not.toHaveBeenCalled()
    } finally {
      document.removeEventListener('fyrqo:navigate-error', own)
      for (const spy of [assign, reload, refused]) spy.mockRestore()
      await navigate('/a')
    }
  })

  test('a form answered with something that is not a page is shown from that answer: no second request', async () => {
    const assigned: string[] = []
    const original = location.assign
    Object.defineProperty(location, 'assign', {
      value: (u: string) => assigned.push(u),
      configurable: true,
    })
    const clicked: { href: string; download: string }[] = []
    const click = HTMLAnchorElement.prototype.click
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      clicked.push({ href: this.href, download: this.download })
    }
    pages['/receipt'] = { html: '{"paid":"20"}', type: 'application/json' }
    pages['/export'] = {
      html: 'invoice,total',
      type: 'text/csv',
      disposition: `attachment; filename="invoices.csv"; filename*=UTF-8''f%C3%A9vrier.csv`,
    }
    const outlet = document.querySelector('fyrqo-outlet') as HTMLElement
    outlet.insertAdjacentHTML(
      'beforeend',
      '<form id="pay" method="post" action="/receipt"><input name="amount" value="20"><button>Pay</button></form><form id="export" method="post" action="/export"><button>Export</button></form>',
    )
    const before = requests.length
    const settle = async (): Promise<void> => {
      for (let i = 0; i < 50 && assigned.length + clicked.length === 0; i++) await Bun.sleep(5)
    }
    submit(document.getElementById('pay') as HTMLFormElement)
    await settle()
    Object.defineProperty(location, 'assign', { value: original, configurable: true })
    // The answer itself, held by the page: nothing more is asked of the server.
    expect(assigned.length).toBe(1)
    expect(assigned[0]).toStartWith('blob:')
    expect(await (await nativeFetch(assigned[0] as string)).text()).toBe('{"paid":"20"}')
    expect(requests.slice(before)).toMatchObject([{ path: '/receipt', method: 'POST' }])
    // An answer to keep: downloaded under its name, and the visitor stays.
    assigned.length = 0
    submit(document.getElementById('export') as HTMLFormElement)
    await settle()
    HTMLAnchorElement.prototype.click = click
    expect(clicked.length).toBe(1)
    expect(clicked[0]?.download).toBe('février.csv')
    expect(clicked[0]?.href).toStartWith('blob:')
    expect(requests.slice(before).map((r) => `${r.method} ${r.path}`)).toEqual([
      'POST /receipt',
      'POST /export',
    ])
    expect(navigation.state.value).toBe('idle')
    // Nothing to show (204): the visitor stays, as the browser would have left them.
    pages['/receipt'] = { html: '', type: '', status: 204 }
    const cancelled: string[] = []
    Object.defineProperty(location, 'assign', {
      value: (u: string) => cancelled.push(u),
      configurable: true,
    })
    submit(document.getElementById('pay') as HTMLFormElement)
    for (let i = 0; i < 20 && navigation.state.value !== 'idle'; i++) await Bun.sleep(5)
    Object.defineProperty(location, 'assign', { value: original, configurable: true })
    expect(cancelled).toEqual([])
    expect(navigation.state.value).toBe('idle')
    expect(requests.slice(before).length).toBe(3)
    document.getElementById('pay')?.remove()
    document.getElementById('export')?.remove()
  })

  test('a form answered with something that could run a script is downloaded, not opened as a page of the app', async () => {
    const assigned: string[] = []
    const original = location.assign
    Object.defineProperty(location, 'assign', {
      value: (u: string) => assigned.push(u),
      configurable: true,
    })
    const clicked: string[] = []
    const click = HTMLAnchorElement.prototype.click
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      clicked.push(this.href)
    }
    pages['/badge'] = {
      html: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      type: 'image/svg+xml',
    }
    const outlet = document.querySelector('fyrqo-outlet') as HTMLElement
    outlet.insertAdjacentHTML(
      'beforeend',
      '<form id="badge" method="post" action="/badge"><button>Make</button></form>',
    )
    submit(document.getElementById('badge') as HTMLFormElement)
    for (let i = 0; i < 50 && assigned.length + clicked.length === 0; i++) await Bun.sleep(5)
    Object.defineProperty(location, 'assign', { value: original, configurable: true })
    HTMLAnchorElement.prototype.click = click
    // Opened from a blob it would run with the app's origin and without its own response headers.
    expect(assigned).toEqual([])
    expect(clicked.length).toBe(1)
    expect(clicked[0]).toStartWith('blob:')
    expect(navigation.state.value).toBe('idle')
  })
  test('restored from the back/forward cache: navigation state resets', () => {
    navigation.state // read
    const e = Object.assign(new Event('pageshow'), { persisted: true })
    dispatchEvent(e)
    expect(navigation.state.value).toBe('idle')
  })

  test('view transitions wrap the swap; a skipped one is not an error; head scripts run', async () => {
    const doc = document as unknown as { startViewTransition?: unknown }
    let wrapped = 0
    doc.startViewTransition = (run: () => void) => {
      wrapped++
      run()
      const skipped = Promise.reject(new DOMException('Transition was skipped', 'AbortError'))
      return { ready: skipped, finished: skipped, updateCallbackDone: Promise.resolve() }
    }
    pages['/vt'] = {
      html: doc_('Animated', '<h1>VT</h1>', '<script data-analytics>window.__headRan = 1</script>'),
    }
    await navigate('/vt')
    delete doc.startViewTransition
    expect(wrapped).toBe(1)
    expect(document.querySelector('h1')?.textContent).toBe('VT')
    expect(document.head.querySelector('script[data-analytics]')).not.toBeNull()
  })

  test('a browser that draws nothing: the page changes without its animation', async () => {
    // As in a covered window: the animation begins with a frame, and none comes until it is skipped.
    const doc = document as unknown as { startViewTransition?: unknown }
    let skipped = 0
    doc.startViewTransition = (run: () => void) => {
      const changed = Promise.withResolvers<void>()
      const ended = Promise.reject(new DOMException('Transition was skipped', 'AbortError'))
      ended.catch(() => {})
      return {
        ready: ended,
        finished: ended,
        updateCallbackDone: changed.promise,
        skipTransition: () => {
          skipped++
          run()
          changed.resolve()
        },
      }
    }
    pages['/no-frame'] = { html: doc_('No frame', '<h1>Changed</h1>') }
    const began = performance.now()
    await navigate('/no-frame')
    delete doc.startViewTransition
    expect(skipped).toBe(1)
    expect(document.querySelector('h1')?.textContent).toBe('Changed')
    expect(navigation.state.value).toBe('idle')
    expect(performance.now() - began).toBeGreaterThanOrEqual(NAV_FRAME_TIMEOUT - 5)
  })

  test('a drawn animation is not skipped afterwards', async () => {
    const doc = document as unknown as { startViewTransition?: unknown }
    let skipped = 0
    doc.startViewTransition = (run: () => void) => {
      run()
      const done = Promise.resolve()
      return {
        ready: done,
        finished: done,
        updateCallbackDone: done,
        skipTransition: () => skipped++,
      }
    }
    pages['/framed'] = { html: doc_('Framed', '<h1>Framed</h1>') }
    await navigate('/framed')
    delete doc.startViewTransition
    await Bun.sleep(NAV_FRAME_TIMEOUT + 50)
    expect(skipped).toBe(0)
  })

  test('a page change writes to <html> only what changes: every element of the page follows it', async () => {
    const html = document.documentElement
    pages['/same'] = { html: doc_('Same', '<h1>Same</h1>') }
    pages['/deutsch'] = {
      html: doc_('Deutsch', '<h1>Hallo</h1>').replace('lang="en"', 'lang="de" dir="ltr"'),
    }
    await navigate('/same')
    const written: string[] = []
    const set = html.setAttribute
    html.setAttribute = (name: string, value: string) => {
      written.push(`${name}=${value}`)
      set.call(html, name, value)
    }
    try {
      await navigate('/framed')
      expect(written.filter((w) => !w.startsWith('data-'))).toEqual([])
      await navigate('/deutsch')
      expect([html.lang, html.dir]).toEqual(['de', 'ltr'])
      await navigate('/same')
      expect([html.lang, html.getAttribute('dir')]).toEqual(['en', null])
    } finally {
      html.setAttribute = set
    }
  })

  test('the progress variable is on the page only while the navigation shows', async () => {
    const html = document.documentElement
    const variable = (): string => html.style.getPropertyValue('--fyrqo-nav-progress')
    pages['/late'] = { html: doc_('Late', '<h1>Late</h1>') }
    pages['/later'] = { html: doc_('Later', '<h1>Later</h1>') }
    const held = Promise.withResolvers<void>()
    gate = held.promise
    const going = navigate('/late')
    while (!html.dataset.nav) await Bun.sleep(1)
    expect(Number(variable())).toBe(navigation.progress.value)
    gate = null
    held.resolve()
    await going
    // Full, so that a bar ends full while it fades out. The next navigation starts without it.
    expect(variable()).toBe('1')
    const next = navigate('/later')
    expect(variable()).toBe('')
    expect(navigation.progress.value).toBeGreaterThan(0)
    await next
  })

  test('viewport prefetch: links that scroll into view are fetched ahead', async () => {
    pages['/seen'] = { html: doc_('Seen', '<h1>seen</h1>') }
    pages['/list'] = { html: doc_('List', '<h1>List</h1><a id="seen" href="/seen">seen</a>') }
    // Links are watched again after every navigation.
    await navigate('/list')
    const link = document.getElementById('seen') as Element
    expect(observed).toContain(link)
    const before = requests.length
    notify([
      { isIntersecting: false, target: link },
      { isIntersecting: true, target: link },
    ])
    expect(requests.length).toBe(before + 1)
    expect(requests.at(-1)?.path).toBe('/seen')
  })

  test('streamed pages: each region replaces its fallback before the page is shown', async () => {
    pages['/streamed'] = {
      html: doc_(
        'Streamed',
        '<h1>Report</h1><fyrqo-suspense id="fq1"><p>Loading…</p></fyrqo-suspense><template data-fq="1"><ul><li>row</li></ul></template><fyrqo-swap></fyrqo-swap>',
      ),
    }
    await navigate('/streamed')
    const outlet = document.querySelector('fyrqo-outlet') as Element
    expect(outlet.querySelector('ul')?.outerHTML).toBe('<ul><li>row</li></ul>')
    expect(outlet.querySelector('fyrqo-suspense, template, script')).toBeNull()
  })
  test('rapid navigations: the last one wins, however slowly the earlier ones answer', async () => {
    pages['/slow'] = { html: doc_('Slow', '<h1>Slow</h1>') }
    pages['/fast'] = { html: doc_('Fast', '<h1>Fast</h1>') }
    delays['/slow'] = 120
    const first = navigate('/slow')
    const second = navigate('/fast')
    await Promise.allSettled([first, second])
    await new Promise((r) => setTimeout(r, 200)) // long after /slow would have answered
    expect(location.pathname).toBe('/fast')
    expect(document.title).toBe('Fast')
    expect(document.querySelector('h1')?.textContent).toBe('Fast')
    expect(navigation.state.value).toBe('idle')
    delete delays['/slow']
  })
})

describe('prefetched pages are bounded', () => {
  /** A link to `path` in the page, brought into view: the router prefetches it at once. */
  const see = (path: string): void => {
    let link = document.querySelector(`a[data-see="${path}"]`)
    if (!link) {
      document
        .querySelector('fyrqo-outlet')
        ?.insertAdjacentHTML('beforeend', `<a data-see="${path}" href="${path}">${path}</a>`)
      link = document.querySelector(`a[data-see="${path}"]`)
    }
    notify([{ isIntersecting: true, target: link as Element }])
  }
  const fetches = (path: string): number => requests.filter((r) => r.path === path).length
  /** Whether the router still holds `path`: seeing its link again asks the server only when it does not. */
  const held = (path: string): boolean => {
    const before = fetches(path)
    see(path)
    return fetches(path) === before
  }

  test('the focus that a new page gets leaves alone what the mouse points at', async () => {
    pages['/focus-here'] = { html: doc_('Here', '<h1>here</h1><a href="/under-mouse">under</a>') }
    pages['/under-mouse'] = { html: doc_('Under', '<h1>under</h1>') }
    // The page comes in under the mouse, and the focus goes to its heading after that.
    const seen = new MutationObserver(() => {
      const link = document.querySelector('a[href="/under-mouse"]')
      if (link) seen.disconnect()
      link?.dispatchEvent(new Event('pointerover', { bubbles: true }))
    })
    seen.observe(document.body, { childList: true, subtree: true })
    await navigate('/focus-here')
    expect(document.activeElement?.tagName).toBe('H1')
    await Bun.sleep(100)
    expect(fetches('/under-mouse')).toBe(1)
  })

  test('viewport and focus prefetch both honor a parent opt-out', async () => {
    const group = document.createElement('div')
    group.dataset.noPrefetch = ''
    const anchor = document.createElement('a')
    anchor.href = '/skip-this-link'
    group.append(anchor)
    document.body.append(group)
    notify([{ isIntersecting: true, target: anchor }])
    anchor.dispatchEvent(new Event('focusin', { bubbles: true }))
    await Bun.sleep(0)
    expect(fetches('/skip-this-link')).toBe(0)
    group.remove()
  })

  test('by their number: past the limit the oldest go, and a request still on its way is stopped', async () => {
    pages['/kept-first'] = { html: doc_('First', '<h1>first</h1>') }
    delays['/kept-first'] = 400
    see('/kept-first')
    for (let i = 0; i < maxEntries; i++) {
      pages[`/many/${i}`] = { html: doc_(`Page ${i}`, `<h1>${i}</h1>`) }
      see(`/many/${i}`)
    }
    // The first was still loading when the limit was passed: nothing waits for it, so its request ends.
    expect(signals['/kept-first']?.aborted).toBe(true)
    expect(held(`/many/${maxEntries - 1}`)).toBe(true)
    expect(held('/many/1')).toBe(true)
    expect(held('/kept-first')).toBe(false)
    delete delays['/kept-first']
  })

  test('by their size: pages that together pass the limit push the oldest out', async () => {
    /** Prefetches `path` and waits until the router has read it all, and so knows its size. */
    const seeWhole = async (path: string): Promise<void> => {
      see(path)
      await read[path]
      await Bun.sleep(5)
    }
    // Held as UTF-16: two bytes a character. Each page is 0.6 of the limit.
    const big = 'x'.repeat(Math.floor(maxBytes * 0.3))
    for (const path of ['/big/1', '/big/2']) pages[path] = { html: doc_('Big', `<p>${big}</p>`) }
    pages['/small'] = { html: doc_('Small', '<h1>small</h1>') }
    // Pages that are not kept (`no-store`) do not count, however many and however large.
    pages['/big/own'] = { html: doc_('Own', `<p>${big}</p>`), cacheControl: 'no-store' }
    for (let i = 0; i < 3; i++) await seeWhole('/big/own')
    await seeWhole('/big/1')
    await seeWhole('/small')
    expect(held('/big/1')).toBe(true)
    await seeWhole('/big/2')
    // The oldest went, and only as many as needed: the small page after it stays.
    expect(held('/small')).toBe(true)
    expect(held('/big/2')).toBe(true)
    expect(held('/big/1')).toBe(false)
    // That last check asked for it again: let it finish before its page is taken away.
    await read['/big/1']
    for (const path of ['/big/1', '/big/2', '/big/own']) delete pages[path]
  })

  test('by their age: a page is let go when it expires, not when the next one is prefetched', async () => {
    pages['/aging'] = { html: doc_('Aging', '<h1>aging</h1>') }
    const timers: { run: () => void; ms: number | undefined }[] = []
    const realSetTimeout = globalThis.setTimeout
    globalThis.setTimeout = ((run: () => void, ms?: number, ...rest: unknown[]) => {
      timers.push({ run, ms })
      return realSetTimeout(run, ms, ...rest)
    }) as typeof setTimeout
    try {
      see('/aging')
    } finally {
      globalThis.setTimeout = realSetTimeout
    }
    expect(held('/aging')).toBe(true)
    // The page's own clock: when `prefetchTtl` has passed, it goes without anything else happening.
    const expiry = timers.filter((t) => t.ms === NAV_PREFETCH_TTL)
    expect(expiry).toHaveLength(Number(NAV_FETCH_TIMEOUT) === NAV_PREFETCH_TTL ? 2 : 1)
    for (const timer of expiry) timer.run()
    expect(held('/aging')).toBe(false)
  })

  test('a click inherits a pending prefetch deadline even after the cache timer is removed', async () => {
    const path = '/prefetch-deadline'
    delays[path] = 50
    const prior = globalThis.setTimeout
    const expiry: Array<() => void> = []
    Object.defineProperty(globalThis, 'setTimeout', {
      configurable: true,
      writable: true,
      value: (run: () => void, ms: number, ...rest: unknown[]) => {
        if (ms === NAV_FETCH_TIMEOUT) expiry.push(run)
        return prior(run, ms, ...rest)
      },
    })
    try {
      see(path)
      document.addEventListener('fyrqo:navigate-error', (e) => e.preventDefault(), { once: true })
      const done = navigate(path)
      await Bun.sleep(5)
      // One callback may also be the cache TTL. That callback now sees an empty cache.
      for (const expire of expiry) expire()
      expect(signals[path]?.aborted).toBe(true)
      await done
      expect(navigation.state.value).toBe('idle')
      expect(navigation.error.value).toBeTruthy()
      expect(fetches(path)).toBe(1)
    } finally {
      globalThis.setTimeout = prior
      delete delays[path]
    }
  })

  test('a page a navigation took is not stopped or counted any more', async () => {
    pages['/taken'] = { html: doc_('Taken', '<h1>taken</h1>') }
    delays['/taken'] = 60
    see('/taken')
    // Clicked while it loads: the navigation waits for the prefetch instead of asking again.
    const done = navigate('/taken')
    for (let i = 0; i <= maxEntries; i++) see(`/many/${i}`)
    await done
    expect(fetches('/taken')).toBe(1)
    expect(signals['/taken']?.aborted).toBe(false)
    expect(document.querySelector('h1')?.textContent).toBe('taken')
    delete delays['/taken']
  })
})

describe('each page its own stylesheet (`css.split`)', () => {
  const sheet = (name: string): string => `<link rel="stylesheet" href="/s/${name}.css">`
  const linked = (name: string): HTMLLinkElement | null =>
    document.head.querySelector(`link[rel="stylesheet"][href="/s/${name}.css"]`)
  /** While on, stylesheets' `load` and `error` wait here until the test lets them go. */
  let holding = false
  const waiting: { link: HTMLLinkElement; event: Event }[] = []
  const release = (): void => {
    holding = false
    for (const { link, event } of waiting.splice(0)) link.dispatchEvent(event)
  }
  beforeAll(() => {
    Object.defineProperty(HTMLLinkElement.prototype, 'dispatchEvent', {
      configurable: true,
      value(this: HTMLLinkElement, event: Event): boolean {
        if (holding && event.eventPhase === Event.NONE && /^(load|error)$/.test(event.type)) {
          waiting.push({ link: this, event })
          return true
        }
        return EventTarget.prototype.dispatchEvent.call(this, event)
      },
    })
  })
  afterAll(() => {
    Reflect.deleteProperty(HTMLLinkElement.prototype, 'dispatchEvent')
  })
  /** Waits for the router to add the stylesheet `name`. */
  const added = async (name: string): Promise<HTMLLinkElement> => {
    for (let i = 0; i < 100 && !linked(name); i++) await Bun.sleep(5)
    return linked(name) as HTMLLinkElement
  }

  test("the next page's sheet loads first, applying to nothing, then the page swaps and the old sheet goes", async () => {
    pages['/styled-a'] = {
      html: doc_('Styled A', '<h1>Styled A</h1>', sheet('shared') + sheet('a')),
    }
    pages['/styled-b'] = {
      html: doc_('Styled B', '<h1>Styled B</h1>', sheet('shared') + sheet('b')),
    }
    await navigate('/styled-a')
    const shared = linked('shared')
    expect(linked('a')).not.toBeNull()
    holding = true
    const done = navigate('/styled-b')
    const b = await added('b')
    // Added next to the shared sheet, where the next page has it, but off until the swap: the page on screen is
    // not restyled by it, nor swapped before it is here.
    expect(b.previousElementSibling).toBe(shared)
    expect(b.getAttribute('media')).toBe('not all')
    await Bun.sleep(20)
    expect(document.querySelector('h1')?.textContent).toBe('Styled A')
    expect(linked('a')).not.toBeNull()
    release()
    await done
    expect(document.querySelector('h1')?.textContent).toBe('Styled B')
    // The same element, now as the page has it; the shared sheet stayed, the old page's went.
    expect(linked('b')).toBe(b)
    expect(b.hasAttribute('media')).toBe(false)
    expect(linked('shared')).toBe(shared)
    expect(linked('a')).toBeNull()
  })

  test('a sheet that never answers holds the swap for `cssTimeout` at most', async () => {
    pages['/styled-c'] = {
      html: doc_('Styled C', '<h1>Styled C</h1>', sheet('shared') + sheet('c')),
    }
    const timers: { run: () => void; ms: number | undefined }[] = []
    const realSetTimeout = globalThis.setTimeout
    globalThis.setTimeout = ((run: () => void, ms?: number, ...rest: unknown[]) => {
      if (ms === NAV_CSS_TIMEOUT) {
        timers.push({ run, ms })
        return 0
      }
      return realSetTimeout(run, ms, ...rest)
    }) as typeof setTimeout
    holding = true
    try {
      const done = navigate('/styled-c')
      await added('c')
      await Bun.sleep(20)
      expect(document.querySelector('h1')?.textContent).toBe('Styled B')
      // The time is up: the page swaps without its sheet's answer.
      expect(timers).toHaveLength(1)
      timers[0]?.run()
      await done
      expect(document.querySelector('h1')?.textContent).toBe('Styled C')
      expect(linked('c')?.hasAttribute('media')).toBe(false)
    } finally {
      globalThis.setTimeout = realSetTimeout
      waiting.splice(0)
      holding = false
    }
  })

  test('prefetch keeps only HTML and the confirmed navigation applies the target stylesheet', async () => {
    pages['/styled-d'] = {
      html: doc_('Styled D', '<h1>Styled D</h1>', sheet('shared') + sheet('d')),
    }
    document
      .querySelector('fyrqo-outlet')
      ?.insertAdjacentHTML('beforeend', '<a id="to-d" href="/styled-d">D</a>')
    notify([{ isIntersecting: true, target: document.getElementById('to-d') as Element }])
    await read['/styled-d']
    await Bun.sleep(5)
    const link = document.getElementById('to-d')
    for (const type of ['focusin', 'mouseover', 'mouseout', 'mouseover'])
      link?.dispatchEvent(new Event(type, { bubbles: true }))
    await Promise.resolve()
    expect(document.head.querySelector('link[rel=preload][as=style]')).toBeNull()
    expect(linked('d')).toBeNull()
    const shared = linked('shared')
    await navigate('/styled-d')
    expect(linked('shared')).toBe(shared)
    expect(linked('d')?.previousElementSibling).toBe(shared)
    expect(linked('d')?.hasAttribute('media')).toBe(false)
    expect(document.head.querySelector('link[rel="preload"][href="/s/d.css"]')).toBeNull()
  })

  test('a superseded navigation leaves no staged links and its late loads cannot release the next page', async () => {
    for (const name of ['early', 'final']) {
      pages[`/pending-${name}`] = {
        html: doc_(name, `<h1>${name}</h1>`, sheet('shared') + sheet('group') + sheet(name)),
      }
    }
    const before = document.title
    holding = true
    const early = navigate('/pending-early')
    const old = await added('group')
    const final = navigate('/pending-final')
    try {
      const leaf = await added('final')
      const current = linked('group')
      expect(old.isConnected).toBe(false)
      expect(linked('early')).toBeNull()
      expect(current).not.toBe(old)
      expect(current?.media).toBe('not all')
      expect(leaf.media).toBe('not all')
      expect(document.title).toBe(before)
    } finally {
      release()
      await Promise.all([early, final])
    }
    expect(document.title).toBe('final')
    expect(linked('final')?.previousElementSibling).toBe(linked('group'))
    expect(document.head.querySelector('[media="not all"]')).toBeNull()
  })

  test('media changes on the same URL still wait for an applicable stylesheet', async () => {
    const name = 'limited'
    pages['/limited-print'] = {
      html: doc_('Print', '<p>Print</p>', sheet(name).replace('<link', '<link media="print"')),
    }
    pages['/limited-all'] = { html: doc_('All', '<p>All</p>', sheet(name)) }
    await navigate('/limited-print')
    holding = true
    const done = navigate('/limited-all')
    try {
      await Bun.sleep(20)
      expect(document.title).toBe('Print')
      expect(document.head.querySelector('[media="not all"]')).not.toBeNull()
    } finally {
      release()
      await done
    }
    expect(document.title).toBe('All')
    expect(linked(name)?.hasAttribute('media')).toBe(false)
  })

  test('scroll positions are read while the page still has its own sheet', async () => {
    const page = (name: string): string =>
      doc_(name, `<div id="box"><x-row>${name}</x-row></div>`, sheet(name))
    pages['/rows-a'] = { html: page('rows-a') }
    pages['/rows-b'] = { html: page('rows-b') }
    await navigate('/rows-a')
    const read: unknown[] = []
    Object.defineProperty(document.getElementById('box'), 'scrollTop', {
      get: () => read.push(linked('rows-a')?.media, linked('rows-b')?.media) && 0,
    })
    await navigate('/rows-b')
    expect(read).toEqual(['', 'not all'])
    expect(document.querySelector('x-row')?.textContent).toBe('rows-b')
  })
})

test('the texts of the islands come before a page in another language, also while no island has started', async () => {
  // The code of the first one is still on its way, and `fyrqo/i18n` with it: nobody else loads them.
  Object.assign(globalThis, { __FYRQO_I18N_ON__: true, saw: [] })
  const page = (lang: string, name: string): string => {
    const code = `saw.push("${name} "+document.documentElement.lang)`
    // (Bun 1.4 runs no other `data:` module.)
    const texts = `data:text/javascript;base64,${btoa(code)}`
    const island = `<fyrqo-island data-c="/i.js" data-l='${texts}'></fyrqo-island>`
    return doc_(name, `<h1>${name}</h1>${island}`).replace('lang="en"', `lang="${lang}"`)
  }
  pages['/one'] = { html: page('en', 'One') }
  pages['/es/uno'] = { html: page('es', 'Uno') }
  pages['/es/dos'] = { html: page('es', 'Dos') }
  document.documentElement.lang = 'en'
  try {
    await navigate('/es/uno')
    expect(document.documentElement.lang).toBe('es')
    // In the same language the islands load them by themselves, once they start.
    await navigate('/es/dos')
    expect(document.querySelector('h1')?.textContent).toBe('Dos')
    await navigate('/one')
    expect(Reflect.get(globalThis, 'saw')).toEqual(['Uno en', 'One es'])
  } finally {
    for (const name of ['__FYRQO_I18N_ON__', 'saw']) Reflect.deleteProperty(globalThis, name)
  }
})

describe('a page that a host answers with in the source language', () => {
  // `routing: 'query'` as the build defines it. The files in the other languages are beside the page.
  const rules: FileRules = {
    source: 'en',
    codes: ['en', 'es'],
    pages: [],
    param: 'lang',
    detect: [],
    crawlers: [],
  }
  const defines = { __FYRQO_I18N_ONE_ADDRESS__: true, __FYRQO_I18N_FILES__: rules }
  const file = (lang: string, main: string): string =>
    doc_('Team', main).replace('lang="en"', `lang="${lang}" data-fyrqo-page="/team"`)
  beforeAll(() => {
    Object.assign(globalThis, defines)
    pages['/team'] = { html: file('en', '<h1>Team</h1>') }
    pages['/office'] = { html: doc_('Office', '<h1>Office</h1>') }
  })
  afterAll(() => {
    for (const name of Object.keys(defines)) Reflect.deleteProperty(globalThis, name)
  })
  const title = (): string | null | undefined => document.querySelector('h1')?.textContent

  test('its file in the language of the reader takes its place, with the shadow roots', async () => {
    const card = '<div class="card"><template shadowrootmode="open"><i>Ana</i></template></div>'
    pages['/team.es.html'] = { html: file('es', `<h1>Equipo</h1>${card}`) }
    await navigate('/team?lang=es')
    const root = document.querySelector('.card')?.shadowRoot
    expect([title(), root?.textContent]).toEqual(['Equipo', 'Ana'])
  })

  /** Where the browser is told to load a page, while `run` does. */
  const loaded = async (run: (assigned: string[]) => Promise<void>): Promise<void> => {
    const assigned: string[] = []
    const assign = spyOn(location, 'assign').mockImplementation((to) => {
      assigned.push(to.toString().slice(location.origin.length))
    })
    await run(assigned).finally(() => assign.mockRestore())
  }

  test('its file from another version, or with a policy that keeps it apart, is the browser’s to load', () =>
    loaded(async (assigned) => {
      const html = file('es', '<h1>Equipo</h1>')
      // (The next version goes live between the page and its file.)
      for (const page of [{ html: html.replace('"b1"', '"b2"') }, { html, policy: 'sandbox' }]) {
        await navigate('/office')
        pages['/team.es.html'] = page
        await navigate('/team?lang=es')
        expect([title(), assigned.pop()]).toEqual(['Office', '/team?lang=es'])
      }
    }))

  test('its file has as much time as a page: a host that does not answer holds no navigation', () =>
    loaded(async (assigned) => {
      await navigate('/office')
      const path = '/team.es.html'
      pages[path] = { html: file('es', '<h1>Equipo</h1>') }
      delays[path] = 60
      delete signals[path]
      const limits: (() => void)[] = []
      const set = globalThis.setTimeout
      const timers = spyOn(globalThis, 'setTimeout').mockImplementation(
        Object.assign((run: () => void, ms?: number, ...rest: unknown[]) => {
          if (ms === NAV_FETCH_TIMEOUT) limits.push(run)
          return set(run, ms, ...rest)
        }, set),
      )
      try {
        const done = navigate('/team?lang=es')
        while (!signals[path]) await Bun.sleep(1)
        for (const passed of limits) passed()
        await done
        expect([title(), assigned]).toEqual(['Office', ['/team?lang=es']])
      } finally {
        timers.mockRestore()
        delete delays[path]
      }
    }))
})

// The last ones: from then on, the router of this file leaves the pages to the browser.
describe('what comes from another version of the app, or for another session', () => {
  const sheet = (name: string): string => `<link rel="stylesheet" href="/${name}.css">`
  const post = async (path: string, html: string, by = '"b1"'): Promise<void> => {
    pages[path] = {
      html: doc_('Form', `<form method="post" action="${path}"></form>`, sheet('b1')),
    }
    if (location.pathname !== path) await navigate(path)
    pages[path] = { html: doc_('Answer', html, sheet('b2')).replace('"b1"', by) }
    const done = ended()
    submit(document.querySelector('form') as HTMLFormElement)
    await done
  }

  test("HTML that is no page of the app is the browser's to show, also as the answer to a form", async () => {
    const assign = spyOn(location, 'assign').mockImplementation(() => {})
    try {
      pages['/pay'] = {
        html: doc_('Pay', '<h1>Pay</h1><form method="post" action="/bank"></form>'),
      }
      pages['/bank'] = { html: '<!doctype html><title>Bank</title><h1>Bank</h1>' }
      await navigate('/pay')
      submit(document.querySelector('form') as HTMLFormElement)
      await Bun.sleep(20)
      expect([document.title, document.querySelector('h1')?.textContent]).toEqual(['Pay', 'Pay'])
      expect(assign.mock.calls.map(([to]) => new URL(to, location.href).pathname)).toEqual([
        '/bank',
      ])
    } finally {
      assign.mockRestore()
    }
  })

  test('what a newer version answers to a form is shown, without its scripts; the next page is loaded', async () => {
    const assigned: string[] = []
    const assign = spyOn(location, 'assign').mockImplementation((to) => {
      assigned.push(new URL(to, location.href).pathname)
    })
    try {
      const before = requests.length
      const html = `<h1>Sent</h1><script>globalThis.ranNewer = 1</script><script type="application/ld+json">{}</script><form method="post" action="/contact"></form>`
      await post('/contact', html, '"b2"')
      expect(document.querySelector('h1')?.textContent).toBe('Sent')
      expect(document.querySelectorAll('fyrqo-outlet script').length).toBe(1)
      expect(Reflect.get(globalThis, 'ranNewer')).toBeUndefined()
      // Its styles are still to load: the ones the page had stay until then, before them.
      const sheets = [...document.head.querySelectorAll('link[rel=stylesheet]')]
      expect(sheets.map((el) => el.getAttribute('href'))).toEqual(['/b1.css', '/b2.css'])
      // So is the next answer on that page.
      const done = ended()
      submit(document.querySelector('form') as HTMLFormElement)
      await done
      expect(requests.slice(before).map((r) => `${r.method} ${r.path}`)).toEqual([
        'GET /contact',
        'POST /contact',
        'POST /contact',
      ])
      expect(assigned).toEqual([])
      await navigate('/a')
      expect(assigned).toEqual(['/a'])
    } finally {
      assign.mockRestore()
    }
  })

  test('what is saved for a session goes with the answer that ends it, also with one that was fetched ahead', async () => {
    const reload = spyOn(location, 'reload').mockImplementation(() => {})
    const stores = [sessionStorage, localStorage]
    try {
      for (const storage of stores)
        for (const key of ['resource:orders', 'theme']) storage.setItem(key, '1')
      pages['/out'] = { html: doc_('Out', ''), session: true }
      const link = document.createElement('a')
      link.href = '/out'
      notify([{ isIntersecting: true, target: link }])
      await read['/out']
      expect(stores.map((s) => [s.getItem('resource:orders'), s.getItem('theme')])).toEqual([
        [null, '1'],
        [null, '1'],
      ])
      // Back can show this page again as the browser kept it: from the server then.
      dispatchEvent(new Event('pageshow'))
      expect(reload).not.toHaveBeenCalled()
      dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
      expect(reload).toHaveBeenCalled()
    } finally {
      reload.mockRestore()
      for (const storage of stores) storage.removeItem('theme')
    }
  })

  test('the browser asks anew for the open address after a form: a reload can put back what was typed', async () => {
    const calls: string[] = []
    const assign = spyOn(location, 'assign').mockImplementation((to) => {
      calls.push(`assign ${new URL(to, location.href).pathname}`)
    })
    const reload = spyOn(location, 'reload').mockImplementation(() => {
      calls.push('reload')
    })
    const { href } = location
    history.replaceState(history.state, '', '/account')
    document.body.innerHTML = '<form method="post" action="/account"><input name="note"></form>'
    try {
      for (const answer of [
        { html: doc_('Account', '').replace('"b1"', '"b3"'), url: '/account' },
        { html: '', status: 204, session: true, to: '/account' },
      ]) {
        pages['/account'] = answer
        submit(document.querySelector('form') as HTMLFormElement)
        while (!calls.length) await Bun.sleep(1)
        expect(calls.splice(0)).toEqual(['assign /account'])
      }
    } finally {
      for (const spy of [assign, reload]) spy.mockRestore()
      history.replaceState(history.state, '', href)
    }
  })
})
