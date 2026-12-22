import '../dom/setup.ts'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { renderApiDocs } from '../../src/api-docs/index.ts'
import { PAGE_SCRIPT } from '../../src/api-docs/script.ts'

const ok = { 200: { description: 'OK' } }
const doc = {
  openapi: '3.2.1',
  info: { title: 'Try', version: '1' },
  servers: [
    { url: 'https://api.example.com', description: 'Production' },
    { url: 'https://staging.example.com', description: 'Staging' },
  ],
  paths: {
    '/v1/users/{id}': {
      get: {
        operationId: 'getUser',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'tags', in: 'query', schema: { type: 'array', items: { type: 'string' } } },
          { name: 'X-Trace', in: 'header', schema: { type: 'string' } },
        ],
        security: [{ bearer: [] }, { key: [] }],
        responses: ok,
      },
    },
    '/v1/teams': {
      post: {
        operationId: 'createTeam',
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { name: { type: 'string' }, size: { type: 'integer' } },
              },
            },
          },
        },
        responses: ok,
      },
    },
    '/v1/basic': {
      // Nested: its heading is an `h4`, like the section labels.
      get: {
        operationId: 'basic',
        'x-fyrqo-group': 'Admin/Basic',
        security: [{ basic: [] }],
        responses: ok,
      },
    },
    '/v2/teams': { get: { operationId: 'listTeams', 'x-fyrqo-status': 'beta', responses: ok } },
  },
  components: {
    securitySchemes: {
      bearer: { type: 'http', scheme: 'bearer' },
      key: { type: 'apiKey', in: 'query', name: 'api_key' },
      basic: { type: 'http', scheme: 'basic' },
    },
  },
}

const calls: { url: string; init: RequestInit }[] = []
let reply = (): Response =>
  new Response('{"ok":true,"html":"<img src=x onerror=alert(1)>"}', {
    status: 201,
    statusText: 'Created',
    headers: { 'x-answer': '42' },
  })
const native = globalThis.fetch
const nativeBeacon = navigator.sendBeacon

const $ = <T extends Element>(s: string, root: ParentNode = document): T => {
  const found = root.querySelector<T>(s)
  if (!found) throw new Error(`no ${s}`)
  return found
}
const form = (id: string) => $<HTMLFormElement>(`#${id} .fq-tryf`)
const field = (f: HTMLFormElement, name: string) =>
  $<HTMLInputElement | HTMLTextAreaElement>(`[name="${name}"]`, f)
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0))
}
const submit = async (f: HTMLFormElement) => {
  f.dispatchEvent(new Event('submit', { cancelable: true }))
  await settle()
}
const saveCredentials = (values: Record<string, string>) => {
  const dialog = $<HTMLDialogElement>('#fq-auth')
  $<HTMLButtonElement>('#fq-auth-open').click()
  for (const [name, value] of Object.entries(values))
    field($<HTMLFormElement>('form', dialog), name).value = value
  // As a person does: the Save button.
  $<HTMLButtonElement>('button[value="save"]', dialog).click()
}

let initialUrl = ''
beforeAll(() => {
  initialUrl = location.href
  history.replaceState({}, '', '/page?x=1')
  const html = renderApiDocs(doc)
  sessionStorage.clear()
  localStorage.clear()
  document.documentElement.innerHTML = html.slice(
    html.indexOf('<head>'),
    html.lastIndexOf('</html>'),
  )
  document.body.dataset.base = 'https://api.example.com'
  globalThis.fetch = Object.assign(
    async (url: string | URL | Request, init: RequestInit = {}) => {
      calls.push({ url: String(url), init })
      return reply()
    },
    { preconnect: native.preconnect },
  )
  navigator.sendBeacon = () => {
    throw new Error('nothing is sent but the "Try it" request')
  }
  new Function(PAGE_SCRIPT)()
})

afterAll(() => {
  history.replaceState({}, '', initialUrl)
  globalThis.fetch = native
  navigator.sendBeacon = nativeBeacon
  sessionStorage.clear()
  document.documentElement.innerHTML = '<head></head><body></body>'
})

describe('"Try it"', () => {
  test('builds the request from the fields: path, query, headers, the chosen environment', async () => {
    const env = $<HTMLSelectElement>('#fq-env')
    env.value = 'https://staging.example.com'
    env.dispatchEvent(new Event('change'))
    expect($('#getUser .fq-base').textContent).toBe('https://staging.example.com')
    const f = form('getUser')
    field(f, 'path:id').value = 'a b/c'
    field(f, 'query:tags').value = 'x, y'
    field(f, 'header:X-Trace').value = 't1'
    field(f, 'headers').value = 'Accept: application/json\nnot a header'
    calls.length = 0
    await submit(f)
    expect(calls).toHaveLength(1)
    const [call] = calls
    expect(call?.url).toBe('https://staging.example.com/v1/users/a%20b%2Fc?tags=x&tags=y')
    const headers = new Headers(call?.init.headers)
    expect(headers.get('x-trace')).toBe('t1')
    expect(headers.get('accept')).toBe('application/json')
    expect(headers.has('authorization')).toBe(false)
    expect(call?.init.body).toBeUndefined()
    // No credentials yet: sent without, and the page says which would do.
    expect($('.fq-out', f).textContent).toContain('Sent without credentials: set bearer or key')
  })

  test('the real response: status, time, size, headers, and the body as text only', async () => {
    const out = $('.fq-out', form('getUser'))
    expect($('.fq-st', out).textContent).toMatch(/^201 Created · \d+ ms · 49 bytes$/)
    expect($('.fq-rh pre', out).textContent).toContain('x-answer: 42')
    expect($('pre code', out).textContent).toBe(
      '{\n  "ok": true,\n  "html": "<img src=x onerror=alert(1)>"\n}',
    )
    expect(out.querySelector('img')).toBeNull()
  })

  test('credentials: kept in this tab only, sent only with the request that needs them', async () => {
    saveCredentials({ bearer: 's3cret', key: 'k3y', 'basic.user': 'ann', 'basic.pass': 'pw' })
    const stored = sessionStorage.getItem('fq:/page:auth') ?? ''
    expect(JSON.parse(stored)).toEqual({
      bearer: 's3cret',
      key: 'k3y',
      'basic.user': 'ann',
      'basic.pass': 'pw',
    })
    expect($('#fq-auth-open').textContent).toBe('Credentials (4)')
    // Nowhere else: not in localStorage, not in the page, not in any other request.
    for (let i = 0; i < localStorage.length; i++)
      expect(localStorage.getItem(localStorage.key(i) ?? '')).not.toContain('s3cret')
    expect(document.documentElement.outerHTML).not.toContain('s3cret')

    calls.length = 0
    await submit(form('getUser'))
    await submit(form('createTeam'))
    await submit(form('basic'))
    expect(calls).toHaveLength(3)
    // The first requirement met: the bearer token, not the API key too.
    expect(new Headers(calls[0]?.init.headers).get('authorization')).toBe('Bearer s3cret')
    expect(calls[0]?.url).not.toContain('k3y')
    // An operation without security gets none of them.
    expect(new Headers(calls[1]?.init.headers).has('authorization')).toBe(false)
    expect(JSON.stringify(calls[1])).not.toContain('s3cret')
    expect(new Headers(calls[2]?.init.headers).get('authorization')).toBe(`Basic ${btoa('ann:pw')}`)
    // Every request goes to the chosen environment only.
    for (const c of calls) expect(c.url.startsWith('https://staging.example.com/')).toBe(true)
  })

  test('another way in: an API key in the query, when it is the one set', async () => {
    saveCredentials({ bearer: '', key: 'k3y', 'basic.user': '', 'basic.pass': '' })
    calls.length = 0
    await submit(form('getUser'))
    expect(calls[0]?.url).toContain('api_key=k3y')
    expect(new Headers(calls[0]?.init.headers).has('authorization')).toBe(false)
  })

  test('the count follows what is saved, as soon as Save is pressed; Close keeps nothing', () => {
    const dialog = $<HTMLDialogElement>('#fq-auth')
    const opener = $<HTMLButtonElement>('#fq-auth-open')
    const form = $<HTMLFormElement>('form', dialog)
    // Typed, pasted or filled in by the browser: what the field holds when Save is pressed counts.
    opener.click()
    field(form, 'bearer').value = 'pasted'
    field(form, 'key').value = ''
    $<HTMLButtonElement>('button[value="save"]', dialog).click()
    expect(opener.textContent).toBe('Credentials (1)')
    expect(JSON.parse(sessionStorage.getItem('fq:/page:auth') ?? '{}')).toEqual({
      bearer: 'pasted',
    })
    // Close: the fields change, nothing is kept.
    opener.click()
    field(form, 'key').value = 'unsaved'
    $<HTMLButtonElement>('button[value="close"]', dialog).click()
    expect(opener.textContent).toBe('Credentials (1)')
    expect(sessionStorage.getItem('fq:/page:auth')).not.toContain('unsaved')
    // A submit with no button named (Enter in a field reaches the form so in some browsers) saves too.
    opener.click()
    field(form, 'key').value = 'entered'
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    expect(opener.textContent).toBe('Credentials (2)')
  })

  test('forget clears them', () => {
    $<HTMLButtonElement>('#fq-auth .fq-clear').click()
    expect(sessionStorage.getItem('fq:/page:auth')).toBeNull()
    expect($('#fq-auth-open').textContent).toBe('Credentials')
  })

  test('the body: fields write into the JSON, which is what is sent', async () => {
    const f = form('createTeam')
    const name = field(f, 'field:name')
    name.value = 'Core'
    name.dispatchEvent(new Event('input'))
    const size = field(f, 'field:size')
    size.value = '7'
    size.dispatchEvent(new Event('input'))
    expect(JSON.parse(field(f, 'body').value)).toEqual({ name: 'Core', size: 7 })
    calls.length = 0
    await submit(f)
    expect(calls[0]?.init.method).toBe('POST')
    expect(calls[0]?.init.body).toBe(field(f, 'body').value)
    expect(new Headers(calls[0]?.init.headers).get('content-type')).toBe('application/json')
  })

  test('a failed request explains CORS', async () => {
    reply = () => {
      throw new TypeError('Failed to fetch')
    }
    await submit(form('createTeam'))
    expect($('.fq-out', form('createTeam')).textContent).toContain(
      'The request failed: Failed to fetch. A server on another origin must allow this page (CORS).',
    )
  })
})

describe('search and the switchers', () => {
  const shown = () =>
    [...document.querySelectorAll<HTMLElement>('.fq-op')].filter((s) => !s.hidden).map((s) => s.id)

  test('the version switcher shows one version, and operations without one', () => {
    const ver = $<HTMLSelectElement>('#fq-ver')
    expect(ver.value).toBe('v2')
    expect(shown()).toEqual(['listTeams'])
    ver.value = 'v1'
    ver.dispatchEvent(new Event('change'))
    expect(shown()).toEqual(['getUser', 'createTeam', 'basic'])
    expect(sessionStorage.getItem('fq:/page:ver')).toBe('"v1"')
  })

  test('search narrows by words; the status filter by status', () => {
    const q = $<HTMLInputElement>('#fq-q')
    q.value = 'post teams'
    q.dispatchEvent(new Event('input'))
    expect(shown()).toEqual(['createTeam'])
    expect($('#fq-count').textContent).toBe('1 result')
    // The changelog, and its link, go too.
    expect($<HTMLElement>('#changelog').hidden).toBe(true)
    expect($<HTMLElement>('.fq-nav li:has(> a[href="#changelog"])').hidden).toBe(true)
    // Enter goes to the first result: focused, and the address points at it.
    q.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }))
    expect(document.activeElement?.id).toBe('createTeam')
    expect(location.hash).toBe('#createTeam')
    q.value = ''
    q.dispatchEvent(new Event('input'))
    const ver = $<HTMLSelectElement>('#fq-ver')
    ver.value = ''
    ver.dispatchEvent(new Event('change'))
    const live = $<HTMLInputElement>('#fq-status input[value="live"]')
    live.checked = false
    live.dispatchEvent(new Event('change'))
    expect(shown()).toEqual(['listTeams'])
  })
})

describe('the page styles', () => {
  /** Every selector of a rule whose declarations contain `decl`, from the page's own stylesheet. */
  const selectorsWith = (decl: string): string[] => {
    const css = [...document.querySelectorAll('style')].map((s) => s.textContent ?? '').join('\n')
    const out: string[] = []
    // Rules inside `@media` and `@supports` too: a selector is the text before `{` back to `}`, `{` or `;`.
    for (const m of css.matchAll(/([^{};]+)\{([^{}]*)\}/g))
      if (m[2]?.includes(decl)) out.push(...(m[1] ?? '').split(',').map((x) => x.trim()))
    return out.filter(Boolean)
  }

  test('paths, names and headings are never case-transformed; section labels are', () => {
    const upper = selectorsWith('text-transform:uppercase')
    expect(upper.length).toBeGreaterThan(0)
    const headings = [...document.querySelectorAll('.fq-op-h')]
    expect(headings.some((h) => h.tagName === 'H4')).toBe(true)
    const keep = [
      ...headings,
      ...document.querySelectorAll('.fq-path'),
      ...document.querySelectorAll('.fq-name'),
    ]
    for (const el of keep)
      for (const sel of upper) expect(`${sel} ${el.matches(sel)}`).toBe(`${sel} false`)
    expect(upper.some((sel) => $('h4.fq-label').matches(sel))).toBe(true)
  })
})
