/** Pages that come alive in a real browser: what the visitor, the browser and its translator did before stays. */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type Browser, chromium, type Page } from 'playwright-core'
import { MATHML_ELEMENTS, SVG_ELEMENTS } from '../packages/fyrqo/src/compiler/html.ts'
import { bunFiles } from '../packages/fyrqo/src/serve/hosts/bun.ts'
import { serveStatic } from '../packages/fyrqo/src/serve/index.ts'
import { buildApp, projects } from '../packages/fyrqo/test/cli/fixtures/app.ts'

const projectsUnderTest = projects()
let server: ReturnType<typeof Bun.serve> | undefined
let browser: Browser
/** Holds back the end of the HTML of `/edit?slow`. */
let rest = Promise.withResolvers<void>()

const fixture = {
  'fyrqo.config.ts':
    "export default { app: { islands: { lifecycle: true }, navigation: { prefetch: 'none', viewTransition: false } } }",
  'src/components/Edit.tsx': `import { signal } from 'fyrqo'
  export function Edit(props) {
    'use island'
    const name = signal('Ann'), bio = signal('Hello'), city = signal('a'), news = signal(false), plan = signal('free')
    const sent = signal(''), heard = signal([])
    return <form id={props.id} onChange={(e) => { heard.value = [...heard.value, e.target.name] }} onSubmit={(e) => {
      e.preventDefault()
      sent.value = [name.value, bio.value, city.value, news.value, plan.value].join('|')
    }}>
      <input name="name" value={name.value} onInput={(e) => { name.value = e.currentTarget.value }} />
      <textarea name="bio" value={bio.value} onInput={(e) => { bio.value = e.currentTarget.value }} />
      <select name="city" value={city.value} onChange={(e) => { city.value = e.currentTarget.value }}>
        <option value="a">Aachen</option><option value="b">Bonn</option>
      </select>
      <input name="news" type="checkbox" checked={news.value} onChange={() => { news.value = !news.value }} />
      <input name="plan" value="free" type="radio" checked={plan.value === 'free'} onChange={() => { plan.value = 'free' }} />
      <input name="plan" value="pro" type="radio" checked={plan.value === 'pro'} onChange={() => { plan.value = 'pro' }} />
      <button>Save</button><output>{sent.value}</output><samp>{heard.value.join(' ')}</samp>
    </form>
  }`,
  'src/routes/edit/+page.tsx': `import { Edit } from '../../components/Edit.tsx'
  export default function Page() { return <main><Edit client:load id="now" /><Edit client:idle id="idle" /></main> }`,
  'src/routes/other/+page.tsx': 'export default function Page() { return <p>other</p> }',
  // A page that is an island: it reads its address, and its form works without the code.
  'src/routes/search/+page.tsx': `import { signal } from 'fyrqo'
  export async function action({ request }) {
    return { got: [...await request.formData()].map((entry) => entry.join('=')).join(' ') }
  }
  export default function Page({ url, form }) {
    const n = signal(0)
    return <main>
      <p>Results for {url.searchParams.get('q')}</p>
      <form method="post"><input name="who" value="Ann" /><button name="how" value="fast"><b>Send</b></button></form>
      <button type="button" onClick={() => n.value++}>{n.value}</button><output>{form ? form.got : 'nothing'}</output>
    </main>
  }`,
  'src/routes/controls/+page.tsx': `import { signal } from 'fyrqo'
  function Controls() {
    'use island'
    const heard = signal('')
    const hear = (e) => { heard.value += e.target.type + ' ' }
    return <form onInput={hear} onChange={hear}>
      <select><option>all</option><option>new</option></select><select size={2}><option>a</option></select>
      <input type="checkbox" /><input type="radio" checked /><input type="range" /><input type="range" value="200" />
      <input type="color" value="#FF0000" /><input type="datetime-local" value="2030-01-01T10:00:00" />
      <input type="date" value="soon" /><input type="number" value="ten" /><input type="email" value=" a@b.c " />
      <input type="text" value={'one\\ntwo'} /><input type="hidden" value="h" /><input type="file" /><input type="submit" />
      <textarea>{'\\nfirst line empty'}</textarea><output>{heard.value}</output>
    </form>
  }
  export default function Page() { return <Controls client:load /> }`,
  // Every element of a drawing and of a formula, each in a component of its own, taken first and drawn after a click.
  'src/routes/names/+page.tsx': `import { signal } from 'fyrqo'
  const drawing = [${[...SVG_ELEMENTS].map((tag) => `() => <${tag} />`)}]
  const formula = [${[...MATHML_ELEMENTS].map((tag) => `() => <${tag} />`)}]
  function Names() {
    'use island'
    const n = signal(0)
    return <div onClick={() => n.value++}>
      <svg>{n.value >= 0 && drawing.map((part) => part())}{n.value >= 0 && <a><title>x</title></a>}</svg>
      <math>{n.value >= 0 && formula.map((part) => part())}{n.value >= 0 && <a>x</a>}</math>
    </div>
  }
  export default function Page() { return <main><Names client:load /></main> }`,
  'src/routes/order/+page.tsx': `import { For, signal } from 'fyrqo'
  function Order() {
    'use island'
    const rows = signal(['a', 'b', 'c', 'd', 'e'])
    const move = (row, by) => {
      const next = rows.value.filter((r) => r !== row)
      next.splice(rows.value.indexOf(row) + by, 0, row)
      rows.value = next
    }
    return <ul><For each={rows.value}>{(row) => <li>
      <input name={row} /><button name="up" onClick={() => move(row, -1)}>{row}</button><button name="down" onClick={() => move(row, 1)} />
    </li>}</For></ul>
  }
  export default function Page() { return <main><Order client:load /></main> }`,
  // HTML of an island's own, in elements whose inside is not read as HTML on its own: an icon, a part of one, a row.
  'src/routes/markup/+page.tsx': `import { signal } from 'fyrqo'
  const ICON = '<path d="M1 1h9"/><circle cx="5" cy="5" r="2"/>'
  function Markup() {
    'use island'
    const n = signal(0)
    return <div onClick={() => n.value++}>
      <svg viewBox="0 0 9 9" innerHTML={ICON} /><svg><title>{n.value}</title><g innerHTML={ICON} /></svg>
      <math innerHTML="<mi>x</mi>" /><table innerHTML="<tbody><tr><td>1</td></tr></tbody>" />
      <p innerHTML={'<img alt="" src="data:,"><br/>'} />
    </div>
  }
  export default function Page() { return <main><Markup client:load /></main> }`,
  // Its code and the start of each island keep the browser busy for 70 ms.
  'src/routes/busy/+page.tsx': `
  const work = () => { for (const end = performance.now() + 70; performance.now() < end; ); }
  if (typeof document !== 'undefined') work()
  function Part({ name }) {
    'use island'
    if (typeof document !== 'undefined') work()
    return <p>{name}</p>
  }
  export default function Page() { return <main><Part client:load name="one" /><Part client:load name="two" /></main> }`,
  'src/routes/cart/+page.tsx': `import { For, Show, signal } from 'fyrqo'
  function Cart({ children }) {
    'use island'
    const n = signal(1)
    const said = signal('')
    return <section>
      <p>Total: {n.value * 12} euros for {n.value} lamps</p>
      <p><Show when={n.value > 1} fallback="Nothing sent yet">Your order was sent</Show></p>
      <ul><For each={Array.from({ length: n.value }, (_, i) => i)}>{(i) => <li>Lamp {i} of {n.value}</li>}</For></ul>
      {children}
      <button onClick={() => { n.value++; said.value = 'added ' + n.value }}>One more</button><output>{said.value}</output>
    </section>
  }
  export default function Page() { return <Cart client:visible>A <b>good</b> choice</Cart> }`,
}

beforeAll(async () => {
  const result = await buildApp(projectsUnderTest.create(fixture))
  const app: { handler: (request: Request) => Promise<Response> } = await import(result.serverEntry)
  const files = { dir: result.clientDir, headers: result.headers }
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const file = await serveStatic(request, files, bunFiles)
      if (file) return file
      const response = await app.handler(request)
      if (!request.url.endsWith('?slow')) return response
      const html = await response.text()
      const cut = html.indexOf('</main>')
      const encoder = new TextEncoder()
      const body = new ReadableStream({
        async start(controller) {
          // Browsers show the first part once it has some length.
          controller.enqueue(encoder.encode(`${html.slice(0, cut)}<!--${'x'.repeat(4096)}-->`))
          await rest.promise
          controller.enqueue(encoder.encode(html.slice(cut)))
          controller.close()
        },
      })
      return new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } })
    },
  })
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  })
}, 90000)
afterAll(async () => {
  await browser?.close()
  server?.stop(true)
  projectsUnderTest.remove()
})

async function open(): Promise<Page> {
  const page = await browser.newPage({ baseURL: `http://127.0.0.1:${server?.port}` })
  page.setDefaultTimeout(5000)
  await page.addInitScript(() => {
    for (const type of ['fyrqo:mismatch', 'fyrqo:island-error', 'error'])
      addEventListener(type, () => {
        document.documentElement.dataset.problem = type
      })
  })
  return page
}

const problem = (page: Page): Promise<string | undefined> =>
  page.evaluate(() => document.documentElement.dataset.problem)

const FORMS = ['#now', '#idle']

/** Fills the form as a visitor does, with real keys. */
async function fill(page: Page, form: string): Promise<void> {
  await page.click(`${form} [name=name]`)
  await page.keyboard.press('End')
  await page.keyboard.type(' Smith')
  await page.click(`${form} textarea`)
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' and more')
  await page.selectOption(`${form} select`, 'b')
  // `check` would want the box to change at once: a click waits while the island loads.
  await page.click(`${form} [name=news]`)
  await page.click(`${form} [value=pro]`)
}

/** What the fields of a form show. */
const shown = (page: Page, form: string): Promise<string> =>
  page.locator(form).evaluate((el) => {
    const data = new FormData(el instanceof HTMLFormElement ? el : undefined)
    return ['name', 'bio', 'city', 'news', 'plan'].map((key) => data.get(key)).join('|')
  })

/** Waits until every island has started and the page has loaded. */
const live = (page: Page): Promise<unknown> =>
  page.waitForFunction(
    () =>
      document.readyState === 'complete' &&
      [...document.querySelectorAll('fyrqo-island')].every(
        (island) => island.getAttribute('data-fyrqo-state') === 'ready',
      ),
  )

const TYPED = 'Ann Smith|Hello and more|b|on|pro'

/** The form shows what was put in, its state has it, and each change was told once. */
async function expectTyped(page: Page, form: string): Promise<void> {
  expect(await shown(page, form)).toBe(TYPED)
  await page.click(`${form} button`)
  expect(await page.textContent(`${form} output`)).toBe(TYPED.replace('on', 'true'))
  const told = await page.textContent(`${form} samp`)
  expect(told?.split(' ').sort()).toEqual(['bio', 'city', 'name', 'news', 'plan'])
}

test('what a visitor types while the page still arrives stays, and Save sends it', async () => {
  rest = Promise.withResolvers<void>()
  const page = await open()
  try {
    await page.goto('/edit?slow', { waitUntil: 'commit' })
    for (const form of FORMS) await fill(page, form)
    rest.resolve()
    await live(page)
    for (const form of FORMS) await expectTyped(page, form)
    expect(await problem(page)).toBeUndefined()
  } finally {
    rest.resolve()
    await page.close()
  }
}, 30000)

test('the HTML an island writes itself is not drawn again when it is the same', async () => {
  const page = await open()
  await page.addInitScript(() => {
    const changed: string[] = []
    addEventListener(
      'readystatechange',
      () => {
        if (document.readyState !== 'interactive') return
        // Everything the server sent is there, and no module has run yet.
        new MutationObserver((records) => {
          for (const { target } of records) changed.push(target.nodeName)
          document.documentElement.dataset.changed = changed.join(' ')
        }).observe(document.querySelector('main') ?? document, { childList: true, subtree: true })
      },
      true,
    )
  })
  await page.goto('/markup')
  await live(page)
  expect(await page.evaluate(() => document.documentElement.dataset.changed)).toBeUndefined()
  await page.click('main svg')
  expect(await page.textContent('main title')).toBe('1')
  expect(await page.locator('svg circle').count()).toBe(2)
  await page.close()
}, 30000)

test('the code of islands and the start of each are tasks of their own: input and frames come between', async () => {
  const page = await browser.newPage()
  await page.addInitScript(() => {
    const tasks: number[] = []
    Reflect.set(globalThis, 'tasks', tasks)
    new PerformanceObserver((list) => {
      for (const { duration } of list.getEntries()) tasks.push(duration)
    }).observe({ type: 'longtask' })
  })
  await page.goto(`${server?.url}busy`)
  await page.waitForFunction(() => {
    const tasks: number[] = Reflect.get(globalThis, 'tasks')
    return tasks.reduce((sum, ms) => sum + ms, 0) >= 200
  })
  const tasks: number[] = await page.evaluate(() => Reflect.get(globalThis, 'tasks'))
  expect(Math.max(...tasks)).toBeLessThan(130)
  await page.close()
})

test('an island that waits for an idle moment also starts on a page that has none', async () => {
  const page = await open()
  await page.addInitScript(() => {
    // One task after the other until the island has started, for 10 s at most.
    const work = (): void => {
      for (const end = performance.now() + 10; performance.now() < end; );
      if (document.querySelector('fyrqo-island[data-fyrqo-state=ready]'))
        document.documentElement.dataset.started = 'while busy'
      else if (performance.now() < 10_000) setTimeout(work)
    }
    for (let i = 0; i < 2; i++) setTimeout(work)
  })
  await page.goto('/cart')
  await page.waitForSelector('[data-started="while busy"]', { timeout: 15_000 })
  await page.close()
}, 30000)

test('what a visitor does while the code of an island loads is told as if it were there', async () => {
  const code = Promise.withResolvers<void>()
  const page = await open()
  try {
    await page.route('**/*Edit*.js', async (route) => {
      await code.promise
      await route.continue()
    })
    await page.goto('/edit', { waitUntil: 'commit' })
    await page.waitForSelector('fyrqo-island[data-fyrqo-state="loading"] #now')
    await fill(page, '#now')
    await page.click('#now button')
    code.resolve()
    await live(page)
    await page.waitForFunction(() => document.querySelector('#now output')?.textContent)
    expect(await page.textContent('#now output')).toBe(TYPED.replace('on', 'true'))
    await expectTyped(page, '#now')
    // The same on an island that is live, for the order.
    await fill(page, '#idle')
    await expectTyped(page, '#idle')
    expect(await page.textContent('#now samp')).toBe((await page.textContent('#idle samp')) ?? '')
    expect(await problem(page)).toBeUndefined()
  } finally {
    code.resolve()
    await page.close()
  }
}, 30000)

test('typing goes on where the cursor is when the island starts, in the middle of a word too', async () => {
  const code = Promise.withResolvers<void>()
  const page = await open()
  try {
    await page.route('**/*Edit*.js', async (route) => {
      await code.promise
      await route.continue()
    })
    await page.goto('/edit', { waitUntil: 'commit' })
    await page.waitForSelector('fyrqo-island[data-fyrqo-state="loading"] #now')
    const { keyboard } = page
    await page.click('#now textarea')
    await keyboard.press('Control+Home')
    await keyboard.type('Oh, ')
    // The browser puts this text in the field only for as long as the input method works on it.
    await page.click('#now [name=name]')
    await keyboard.press('End')
    const input = await page.context().newCDPSession(page)
    const compose = (text: string) =>
      input.send('Input.imeSetComposition', { text, selectionStart: 1, selectionEnd: 1 })
    await compose('に')
    code.resolve()
    await live(page)
    await compose('にほ')
    await input.send('Input.insertText', { text: '日本' })
    expect(await page.inputValue('#now [name=name]')).toBe('Ann日本')
    await page.locator('#now textarea').focus()
    await keyboard.type('yes. ')
    expect(await page.inputValue('#now textarea')).toBe('Oh, yes. Hello')
    await page.click('#now button')
    expect(await page.textContent('#now output')).toStartWith('Ann日本|Oh, yes. Hello|')
    expect(await problem(page)).toBeUndefined()
  } finally {
    code.resolve()
    await page.close()
  }
}, 30000)

test('every element of a drawing and of a formula is one, from the server and drawn', async () => {
  const page = await open()
  await page.goto('/names')
  await live(page)
  const read = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('main svg *, main math *')].map(
        (el) => `${el.namespaceURI?.split('/').at(-1)} ${el.localName}`,
      ),
    )
  const wanted = [
    ...[...SVG_ELEMENTS, 'a', 'title'].map((tag) => `svg ${tag}`),
    ...[...MATHML_ELEMENTS, 'a'].map((tag) => `MathML ${tag}`),
  ]
  expect(await read()).toEqual(wanted)
  expect(await problem(page)).toBeUndefined()
  await page.evaluate(() => {
    document.querySelector('main svg a')?.setAttribute('id', 'old')
    document.querySelector<HTMLElement>('main div')?.click()
  })
  expect(await page.locator('#old').count()).toBe(0)
  expect(await read()).toEqual(wanted)
  await page.close()
}, 30000)

test('a row that moves keeps the focus and what is typed in it', async () => {
  const page = await open()
  await page.goto('/order')
  await live(page)
  const state = () =>
    page.evaluate(() => {
      const at = document.activeElement
      return `${document.querySelector('main ul')?.textContent?.replace(/\s/g, '')} ${at?.parentElement?.textContent?.trim()} ${at?.getAttribute('name')}`
    })
  await page.fill('[name=c]', 'typed')
  await page.locator('li', { hasText: 'c' }).locator('[name=up]').focus()
  const seen: string[] = []
  for (const key of ['up', 'up', 'down', 'down', 'down', 'down']) {
    if (key === 'down' && seen.length === 2) await page.keyboard.press('Tab')
    await page.keyboard.press('Enter')
    seen.push(await state())
  }
  expect(seen).toEqual([
    'acbde c up',
    'cabde c up',
    'acbde c down',
    'abcde c down',
    'abdce c down',
    'abdec c down',
  ])
  expect(await page.inputValue('[name=c]')).toBe('typed')
  await page.close()
}, 30000)

test('a page that is an island reads its address, and its form is sent though the code does not come', async () => {
  const code = Promise.withResolvers<void>()
  const page = await open()
  try {
    await page.goto('/search?q=lamp')
    await live(page)
    await page.click('[type=button]')
    expect(await page.textContent('main')).toBe('Results for lampSend1nothing')
    expect(await problem(page)).toBeUndefined()
    await page.clock.install()
    await page.route(/\/_fyrqo\/.*\.js/, async (route) => {
      await code.promise
      await route.continue()
    })
    await page.goto('/search?q=chair', { waitUntil: 'commit' })
    await page.click('b')
    await page.waitForSelector('fyrqo-island[aria-busy=true]')
    await page.clock.fastForward(5000)
    await page.waitForFunction(() => document.querySelector('output')?.textContent !== 'nothing')
    expect(await page.textContent('main')).toBe('Results for chairSend0who=Ann how=fast')
  } finally {
    code.resolve()
    await page.close()
  }
}, 30000)

test('what the browser puts back after Back stays, and Save sends it', async () => {
  const page = await open()
  try {
    await page.goto('/edit')
    await live(page)
    for (const form of FORMS) await fill(page, form)
    await page.goto('/other')
    await page.goBack()
    await live(page)
    for (const form of FORMS) await expectTyped(page, form)
    expect(await problem(page)).toBeUndefined()
  } finally {
    await page.close()
  }
}, 30000)

test('controls that make their own first value send no event when the island starts', async () => {
  const page = await open()
  try {
    await page.goto('/controls')
    await live(page)
    await page.waitForTimeout(50)
    expect(await page.textContent('output')).toBe('')
    expect(await problem(page)).toBeUndefined()
  } finally {
    await page.close()
  }
}, 20000)

/** Text of the cart for `n` lamps after `n - 1` clicks. */
const cart = (n: number): string =>
  [
    `Total: ${n * 12} euros for ${n} lamps`,
    n > 1 ? 'Your order was sent' : 'Nothing sent yet',
    ...Array.from({ length: n }, (_, i) => `Lamp ${i} of ${n}`),
    'A good choice',
    'One more',
    n > 1 ? `added ${n}` : '',
  ].join('')

/** What Chrome's page translation does: a `<font>` in the place of each text, and of each text that comes later. */
const translate = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const run = () => {
      const texts = document.createTreeWalker(document.querySelector('section') as Element, 4)
      const found: Node[] = []
      while (texts.nextNode()) found.push(texts.currentNode)
      for (const text of found) {
        if (!text.nodeValue?.trim() || text.parentElement?.closest('font')) continue
        const font = document.createElement('font')
        font.append(document.createElement('font'))
        font.firstElementChild?.append(text.nodeValue.toUpperCase())
        text.parentNode?.replaceChild(font, text)
      }
    }
    run()
    new MutationObserver(run).observe(document.body, {
      childList: true,
      characterData: true,
      subtree: true,
    })
  })

test('a page that the browser translates shows each value once, whenever the island starts', async () => {
  for (const when of ['before', 'after']) {
    const code = Promise.withResolvers<void>()
    const page = await open()
    try {
      await page.route('**/*.js', async (route) => {
        await code.promise
        await route.continue()
      })
      await page.goto('/cart', { waitUntil: 'commit' })
      await page.waitForSelector('section button')
      if (when === 'before') await translate(page)
      code.resolve()
      await live(page)
      if (when === 'after') await translate(page)
      const section = page.locator('section')
      expect(await section.textContent()).toBe(cart(1).toUpperCase())
      for (let n = 2; n < 5; n++) {
        await page.click('button')
        await page.waitForFunction((n) => {
          const text = document.querySelector('output')?.textContent
          return text === `ADDED ${n}`
        }, n)
        expect(await section.textContent()).toBe(cart(n).toUpperCase())
      }
      expect(await problem(page)).toBeUndefined()
    } finally {
      code.resolve()
      await page.close()
    }
  }
}, 30000)

test('a page that lost its comments, as in the translation of Firefox, shows each value once', async () => {
  const page = await open()
  try {
    await page.goto('/cart')
    await live(page)
    for (let n = 1; n < 5; n++) {
      if (n > 1) await page.click('button')
      expect(await page.locator('section').textContent()).toBe(cart(n))
      await page.evaluate(() => {
        const comments = document.createTreeWalker(document.body, NodeFilter.SHOW_COMMENT)
        const found: Node[] = []
        while (comments.nextNode()) found.push(comments.currentNode)
        for (const comment of found) comment.parentNode?.removeChild(comment)
      })
    }
    expect(await problem(page)).toBeUndefined()
  } finally {
    await page.close()
  }
}, 20000)
