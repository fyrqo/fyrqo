/**
 * An extension in a real browser, for `e2e/extension.test.ts`: Chrome through the DevTools protocol, Firefox through
 * WebDriver BiDi. Both load it as a developer does, into a profile of their own, and get real clicks.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Page } from 'playwright-core'
import { isRecord } from '../../../packages/fyrqo/src/config/guards.ts'
import { chromePlaces, firefoxPlaces } from './places.ts'
import { type Browser, LIMIT, middle, type Send, type Tab, text, until } from './view.ts'

const CHROME = process.env.CHROME_PATH ?? '/usr/bin/google-chrome'
const FIREFOX = process.env.FIREFOX_PATH ?? '/usr/bin/firefox'

/**
 * What a browser starts with. Also a headless one reaches the desktop of whoever runs the test, over D-Bus: it could
 * open a real dialog there.
 */
const { DISPLAY: _x11, WAYLAND_DISPLAY: _wayland, ...rest } = process.env
const ENVIRONMENT = { ...rest, DBUS_SESSION_BUS_ADDRESS: 'disabled:' }

/** Why the extension can't be tried in this Firefox, or `undefined` when it can. */
export function withoutFirefox(): string | undefined {
  if (!existsSync(FIREFOX)) return `no Firefox at ${FIREFOX} (FIREFOX_PATH)`
  const start = readFileSync(FIREFOX).subarray(0, 4096).toString('latin1')
  if (start.startsWith('#!') && start.includes('/snap/'))
    return `${FIREFOX} is a snap, which cannot read a profile of the test (FIREFOX_PATH: one from mozilla.org)`
  return undefined
}

export async function chrome(folder: string): Promise<Browser> {
  const profile = mkdtempSync(join(tmpdir(), 'fyrqo-chrome-'))
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: CHROME,
    env: ENVIRONMENT,
    args: ['--enable-unsafe-extension-debugging'],
    // Playwright turns extensions off.
    ignoreDefaultArgs: ['--disable-extensions'],
    viewport: { width: 420, height: 420 },
  })
  const session = await context.browser()?.newBrowserCDPSession()
  if (!session) throw new Error('Chrome has no DevTools session')
  // Not in Playwright's list of methods yet.
  const method: unknown = Reflect.get(session, 'send')
  if (typeof method !== 'function') throw new Error('the DevTools session cannot send')
  const send: Send = async (name, params) => method.call(session, name, params)
  // Chrome lists what it has against an extension only in developer mode, and only from then on.
  const list = await context.newPage()
  await list.goto('chrome://extensions')
  await list.evaluate(
    'chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true })',
  )
  const loaded = await send('Extensions.loadUnpacked', { path: folder })
  const id = text(loaded, ['id'])
  const base = `chrome-extension://${id}/`
  const errors: string[] = []
  const watch = (page: Page): void => {
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
      if (m.type() === 'error' && page.url().startsWith(base)) errors.push(m.text())
    })
  }
  context.on('page', watch)
  const tab = (page: Page): Tab => {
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
  }
  const open = async (address: string): Promise<Tab> => {
    const page = await context.newPage()
    await page.goto(new URL(address, base).href)
    return tab(page)
  }
  return {
    open,
    newTab: () => open('chrome://newtab'),
    ...chromePlaces(context, session, send, base),
    tabs: async () => context.pages().map((p) => p.url()),
    async errors() {
      const own = `chrome.developerPrivate.getExtensionInfo(${JSON.stringify(id)}).then((i) =>
        JSON.stringify([...i.manifestErrors, ...i.runtimeErrors, ...i.installWarnings]
          .map((e) => e.message ?? e)))`
      const listed: unknown = JSON.parse(String(await list.evaluate(own)))
      return [...errors, ...(Array.isArray(listed) ? listed.map(String) : ['no list of errors'])]
    },
    async close() {
      await context.close()
      rmSync(profile, { recursive: true, force: true })
    },
  }
}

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

/** A page of a tab of Firefox. */
function firefoxTab(
  send: Send,
  evaluate: (context: string, expression: string) => Promise<unknown>,
  context: string,
): Tab {
  const read = async (expression: string): Promise<string> =>
    text(await evaluate(context, `(async () => String(await (${expression})))()`), ['value'])
  return {
    read,
    async click(element, button = 'left') {
      const at = await middle(read, element)
      const press = { button: button === 'left' ? 0 : 1 }
      const actions = [
        { type: 'pointerMove', ...at },
        { type: 'pointerDown', ...press },
        { type: 'pointerUp', ...press },
      ]
      await send('input.performActions', {
        context,
        actions: [{ type: 'pointer', id: 'mouse', actions }],
      })
    },
    async screenshot(file) {
      const shot = await send('browsingContext.captureScreenshot', { context })
      writeFileSync(file, Buffer.from(text(shot, ['data']), 'base64'))
    },
  }
}

/** Starts Firefox with the extension. `newTab` is the file that it shows in a new tab, if it has one. */
export async function firefox(zip: string, id: string, newTab = ''): Promise<Browser> {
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
      env: { ...ENVIRONMENT, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' },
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
  /** The tab that `make` opens in the browser's window, once it shows `address`. */
  const opened = async (address: string, make: string): Promise<Tab> => {
    const before = new Set((await tree()).map((t) => t.context))
    await evaluate(window, make)
    const context = await until(
      address,
      async () => (await tree()).find((t) => !before.has(t.context) && t.url === address)?.context,
    )
    const tab = firefoxTab(send, evaluate, context)
    await until(`${address} to load`, async () =>
      (await tab.read('document.readyState')) === 'complete' ? true : undefined,
    )
    return tab
  }
  const open = (address: string): Promise<Tab> => {
    const url = new URL(address, base).href
    const make = `void (gBrowser.selectedTab = gBrowser.addTrustedTab(${JSON.stringify(url)}))`
    return opened(url, make)
  }
  return {
    open,
    // What Ctrl+T does.
    newTab: () => opened(`${base}${newTab}`, 'void BrowserCommands.openTab()'),
    ...firefoxPlaces(open, (expression) => evaluate(window, expression), id, base),
    tabs: async () => (await tree()).map((t) => t.url),
    async errors() {
      const all = `JSON.stringify([
        ...WebExtensionPolicy.getByID(${JSON.stringify(id)}).extension.warnings,
        ...Services.console.getMessageArray().map(String).filter((m) => m.includes(${JSON.stringify(base)})),
      ])`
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
