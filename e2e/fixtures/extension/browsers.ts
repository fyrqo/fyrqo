/**
 * An extension in a real browser, for `e2e/extension.test.ts`: Chrome through the DevTools protocol, Firefox through
 * WebDriver BiDi. Both load it as a developer does, into a profile of their own, and get real clicks.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Page } from 'playwright-core'
import { isRecord } from '../../../packages/fyrqo/src/config/guards.ts'

const CHROME = process.env.CHROME_PATH ?? '/usr/bin/google-chrome'
const FIREFOX = process.env.FIREFOX_PATH ?? '/usr/bin/firefox'
/** Milliseconds that anything here may take. */
const LIMIT = 20_000

/** A tab with a page of the extension, or of a site. */
export interface Tab {
  /** The value of an expression in the page, as text. */
  read: (expression: string) => Promise<string>
  /** A click in the middle of the element that the expression gives. */
  click: (element: string, button?: 'left' | 'middle') => Promise<void>
  screenshot: (file: string) => Promise<void>
}

export interface Browser {
  /** Opens a page of the extension by the name of its file, or a site by its address. */
  open: (page: string) => Promise<Tab>
  /** The addresses of all tabs. */
  tabs: () => Promise<string[]>
  /** What the browser refused or an extension's page threw. */
  errors: () => Promise<string[]>
  close: () => Promise<void>
}

/** Why the extension can't be tried in this Firefox, or `undefined` when it can. */
export function withoutFirefox(): string | undefined {
  if (!existsSync(FIREFOX)) return `no Firefox at ${FIREFOX} (FIREFOX_PATH)`
  const start = readFileSync(FIREFOX).subarray(0, 4096).toString('latin1')
  if (start.startsWith('#!') && start.includes('/snap/'))
    return `${FIREFOX} is a snap, which cannot read a profile of the test (FIREFOX_PATH: one from mozilla.org)`
  return undefined
}

/** Waits until `check` gives a value. One that fails is asked again: a page that is being left answers nothing. */
export async function until<T>(what: string, check: () => Promise<T | undefined>): Promise<T> {
  const end = Date.now() + LIMIT
  for (;;) {
    let cause: unknown
    const value = await check().catch((error: unknown) => {
      cause = error
      return undefined
    })
    if (value !== undefined) return value
    if (Date.now() > end) throw new Error(`waited ${LIMIT} ms for ${what}`, { cause })
    await Bun.sleep(50)
  }
}

/**
 * The middle of an element, once a click there reaches it. A view transition between two pages lies over them for a
 * moment and takes the click.
 */
async function middle(read: Tab['read'], element: string): Promise<{ x: number; y: number }> {
  const at = `((e) => {
    const { x, y, width, height } = e.getBoundingClientRect()
    const at = { x: Math.round(x + width / 2), y: Math.round(y + height / 2) }
    return JSON.stringify(e.contains(e.getRootNode().elementFromPoint(at.x, at.y)) ? at : null)
  })(${element})`
  return until(`${element} to take a click`, async () => {
    const found: unknown = JSON.parse(await read(at))
    return isRecord(found) ? { x: Number(found.x), y: Number(found.y) } : undefined
  })
}

const text = (value: unknown, path: readonly string[]): string => {
  let at = value
  for (const name of path) at = isRecord(at) ? at[name] : undefined
  if (typeof at !== 'string') throw new Error(`no ${path.join('.')} in ${JSON.stringify(value)}`)
  return at
}

export async function chrome(folder: string): Promise<Browser> {
  const profile = mkdtempSync(join(tmpdir(), 'fyrqo-chrome-'))
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: CHROME,
    args: ['--enable-unsafe-extension-debugging'],
    // Playwright turns extensions off.
    ignoreDefaultArgs: ['--disable-extensions'],
    viewport: { width: 420, height: 420 },
  })
  const session = await context.browser()?.newBrowserCDPSession()
  if (!session) throw new Error('Chrome has no DevTools session')
  // Not in Playwright's list of methods yet.
  const send: unknown = Reflect.get(session, 'send')
  if (typeof send !== 'function') throw new Error('the DevTools session cannot send')
  const loaded: unknown = await send.call(session, 'Extensions.loadUnpacked', { path: folder })
  const base = `chrome-extension://${text(loaded, ['id'])}/`
  const errors: string[] = []
  const watch = (page: Page): void => {
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
      if (m.type() === 'error' && page.url().startsWith(base)) errors.push(m.text())
    })
  }
  context.on('page', watch)
  return {
    async open(address) {
      const page = await context.newPage()
      await page.goto(new URL(address, base).href)
      const read = async (expression: string): Promise<string> =>
        String(await page.evaluate(expression))
      return {
        read,
        async click(element, button = 'left') {
          const { x, y } = await middle(read, element)
          await page.mouse.click(x, y, { button })
        },
        async screenshot(file) {
          await page.screenshot({ path: file })
        },
      }
    },
    tabs: async () => context.pages().map((p) => p.url()),
    errors: async () => errors,
    async close() {
      await context.close()
      rmSync(profile, { recursive: true, force: true })
    },
  }
}

type Send = (method: string, params: Record<string, unknown>) => Promise<unknown>

/** A connection to Firefox's WebDriver BiDi server. */
async function bidi(address: string): Promise<Send> {
  const socket = new WebSocket(`${address}/session`)
  const { promise: opened, resolve: open, reject: fail } = Promise.withResolvers<void>()
  socket.onopen = () => open()
  socket.onerror = () => fail(new Error(`no connection to ${address}`))
  const waiting = new Map<number, (answer: Record<string, unknown>) => void>()
  socket.onmessage = ({ data }) => {
    const answer: unknown = JSON.parse(String(data))
    if (isRecord(answer) && typeof answer.id === 'number') waiting.get(answer.id)?.(answer)
  }
  await opened
  let last = 0
  return (method, params) => {
    const { promise, resolve, reject } = Promise.withResolvers<unknown>()
    const id = ++last
    const late = setTimeout(() => reject(new Error(`${method}: no answer`)), LIMIT)
    waiting.set(id, (answer) => {
      clearTimeout(late)
      waiting.delete(id)
      if (answer.type === 'error') reject(new Error(`${method}: ${String(answer.message)}`))
      else resolve(answer.result)
    })
    socket.send(JSON.stringify({ id, method, params }))
    return promise
  }
}

/** The address of the BiDi server, which Firefox writes when it is ready. The rest of its output is read and dropped. */
async function listening(output: ReadableStream<Uint8Array>): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>()
  const read = async (): Promise<void> => {
    const decoder = new TextDecoder()
    let said = ''
    for await (const part of output) {
      if (said.length < 100_000) said += decoder.decode(part, { stream: true })
      const address = /WebDriver BiDi listening on (ws:\S+)/.exec(said)?.[1]
      if (address) resolve(address)
    }
    reject(new Error(`Firefox ended:\n${said}`))
  }
  void read()
  return promise
}

export async function firefox(zip: string, id: string): Promise<Browser> {
  const profile = mkdtempSync(join(tmpdir(), 'fyrqo-firefox-'))
  // Firefox gives each extension an address by chance. The test has to know it.
  const uuid = crypto.randomUUID()
  const uuids = JSON.stringify(JSON.stringify({ [id]: uuid }))
  writeFileSync(
    join(profile, 'user.js'),
    `user_pref("extensions.webextensions.uuids", ${uuids});\n`,
  )
  const process_ = Bun.spawn(
    [FIREFOX, '--headless', '--no-remote', '--profile', profile, '--remote-debugging-port', '0'],
    {
      stdout: 'ignore',
      stderr: 'pipe',
      // BiDi alone opens no page of an extension: the browser's own window does it.
      env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' },
    },
  )
  const send = await bidi(await listening(process_.stderr))
  await send('session.new', { capabilities: {} })
  await send('webExtension.install', { extensionData: { type: 'archivePath', path: zip } })
  const base = `moz-extension://${uuid}/`
  const evaluate = async (context: string, expression: string): Promise<unknown> => {
    const answer = await send('script.evaluate', {
      expression,
      target: { context },
      awaitPromise: true,
    })
    if (isRecord(answer) && answer.type === 'exception')
      throw new Error(text(answer, ['exceptionDetails', 'text']))
    return isRecord(answer) ? answer.result : undefined
  }
  const tree = async (scope?: 'chrome'): Promise<{ context: string; url: string }[]> => {
    const answer = await send('browsingContext.getTree', scope ? { 'moz:scope': scope } : {})
    const all = isRecord(answer) && Array.isArray(answer.contexts) ? answer.contexts : []
    return all.map((c) => ({ context: text(c, ['context']), url: text(c, ['url']) }))
  }
  const window = (await tree('chrome'))[0]?.context
  if (!window) throw new Error('Firefox has no window')
  return {
    async open(address) {
      const url = new URL(address, base).href
      const before = new Set((await tree()).map((t) => t.context))
      await evaluate(
        window,
        `void (gBrowser.selectedTab = gBrowser.addTrustedTab(${JSON.stringify(url)}))`,
      )
      const context = await until(
        url,
        async () => (await tree()).find((t) => !before.has(t.context) && t.url === url)?.context,
      )
      const read = async (expression: string): Promise<string> =>
        text(await evaluate(context, `String(${expression})`), ['value'])
      await until(`${url} to load`, async () =>
        (await read('document.readyState')) === 'complete' ? true : undefined,
      )
      return {
        read,
        async click(element, button = 'left') {
          const at = await middle(read, element)
          const press = { button: button === 'left' ? 0 : 1 }
          await send('input.performActions', {
            context,
            actions: [
              {
                type: 'pointer',
                id: 'mouse',
                actions: [
                  { type: 'pointerMove', ...at },
                  { type: 'pointerDown', ...press },
                  { type: 'pointerUp', ...press },
                ],
              },
            ],
          })
        },
        async screenshot(file) {
          const shot = await send('browsingContext.captureScreenshot', { context })
          writeFileSync(file, Buffer.from(text(shot, ['data']), 'base64'))
        },
      }
    },
    tabs: async () => (await tree()).map((t) => t.url),
    async errors() {
      const all = `JSON.stringify(Services.console.getMessageArray().map(String).filter((m) => m.includes(${JSON.stringify(base)})))`
      const found: unknown = JSON.parse(text(await evaluate(window, all), ['value']))
      return Array.isArray(found) ? found.map(String) : []
    },
    async close() {
      await send('browser.close', {}).catch(() => {})
      process_.kill()
      await process_.exited
      rmSync(profile, { recursive: true, force: true })
    },
  }
}
