/**
 * The places of a browser besides its tabs that show a page of an extension: the popup, the side panel and the
 * developer tools. Neither protocol lists them as tabs, so each browser is asked in its own way.
 */
import type { BrowserContext, CDPSession } from 'playwright-core'
import { isRecord } from '../../../packages/fyrqo/src/config/guards.ts'
import { type Browser, LIMIT, middle, type Send, text, until, type View } from './view.ts'

type Places = Pick<Browser, 'popup' | 'sidePanel' | 'devtools'>

/** The page of a target of Chrome that is no tab. */
async function targetView(session: CDPSession, send: Send, targetId: string): Promise<View> {
  const attached = await send('Target.attachToTarget', { targetId, flatten: false })
  const sessionId = text(attached, ['sessionId'])
  const waiting = new Map<number, (answer: Record<string, unknown>) => void>()
  session.on('Target.receivedMessageFromTarget', (event) => {
    const answer: unknown = event.sessionId === sessionId ? JSON.parse(event.message) : undefined
    if (isRecord(answer) && typeof answer.id === 'number') waiting.get(answer.id)?.(answer)
  })
  let last = 0
  const ask = async (method: string, params: Record<string, unknown>): Promise<unknown> => {
    const { promise, resolve } = Promise.withResolvers<Record<string, unknown>>()
    const id = ++last
    waiting.set(id, resolve)
    const message = JSON.stringify({ id, method, params })
    await send('Target.sendMessageToTarget', { sessionId, message })
    const answer = await promise
    waiting.delete(id)
    if (answer.error) throw new Error(`${method}: ${JSON.stringify(answer.error)}`)
    return answer.result
  }
  const read = async (expression: string): Promise<string> => {
    const answer = await ask('Runtime.evaluate', {
      expression: `(async () => String(await (${expression})))()`,
      awaitPromise: true,
      returnByValue: true,
    })
    return text(answer, ['result', 'value'])
  }
  return {
    read,
    async click(element, button = 'left') {
      const at = await middle(read, element)
      for (const type of ['mousePressed', 'mouseReleased'])
        await ask('Input.dispatchMouseEvent', { type, ...at, button, clickCount: 1 })
    },
  }
}

export function chromePlaces(
  context: BrowserContext,
  session: CDPSession,
  send: Send,
  base: string,
): Places {
  const view = async (what: string, is: (url: string) => boolean): Promise<View> => {
    const targetId = await until(what, async () => {
      const answer = await send('Target.getTargets', {})
      const all = isRecord(answer) && Array.isArray(answer.targetInfos) ? answer.targetInfos : []
      const found = all.find((t) => is(text(t, ['url'])))
      return found ? text(found, ['targetId']) : undefined
    })
    return targetView(session, send, targetId)
  }
  /** Runs what Chrome only allows after a click of the user, in a page of the extension. */
  const gesture = async (expression: string): Promise<void> => {
    const page = await context.newPage()
    await page.goto(`${base}options.html`)
    const { exceptionDetails } = await (await context.newCDPSession(page)).send(
      'Runtime.evaluate',
      { expression, userGesture: true, awaitPromise: true },
    )
    if (exceptionDetails) throw new Error(JSON.stringify(exceptionDetails))
  }
  const page = (file: string): Promise<View> => view(file, (url) => url === `${base}${file}`)
  return {
    async popup(file) {
      await gesture('chrome.action.openPopup()')
      return page(file)
    },
    async sidePanel(file) {
      await gesture(
        'chrome.windows.getCurrent().then(({ id }) => chrome.sidePanel.open({ windowId: id }))',
      )
      return page(file)
    },
    async devtools(title, file) {
      const site = await context.newPage()
      await site.goto('data:text/html,A site')
      const info: unknown = await (await context.newCDPSession(site)).send('Target.getTargetInfo')
      await send('Target.openDevTools', { targetId: text(info, ['targetInfo', 'targetId']) })
      const tools = await view('the developer tools', (url) => url.startsWith('devtools://'))
      await until(`the panel ${title}`, async () => {
        const chosen = await tools.read(`import('./ui/legacy/legacy.js').then((ui) => {
          const pane = ui.InspectorView.InspectorView.instance().tabbedPane
          const tab = pane.tabs.find((t) => t.title === ${JSON.stringify(title)})
          return tab ? pane.selectTab(tab.id) : undefined
        })`)
        return chosen === 'true' ? true : undefined
      })
      return page(file)
    },
  }
}

/**
 * The page in a `<browser>` element of Firefox's window. WebDriver BiDi has no context for one that is no tab, so a
 * frame script reads the page and sends the click. While Firefox moves the element or changes its process, an answer
 * is lost: a read then fails soon, for `until` to ask again.
 */
function frameView(run: (expression: string) => Promise<unknown>, element: string): View {
  let asked = 0
  const inside = async (code: string, limit: number): Promise<string> => {
    // A name for each question: an answer that comes too late is not taken for the next one's.
    const name = `'fyrqo-test-${++asked}'`
    const script = `(async () => {
      let answer
      try { answer = { value: String(await (${code})) } } catch (e) { answer = { error: String(e) } }
      sendAsyncMessage(${name}, answer)
    })()`
    const answer = await run(`new Promise((done) => {
      const { messageManager } = ${element}
      const end = (data) => {
        clearTimeout(late)
        messageManager.removeMessageListener(${name}, heard)
        done(JSON.stringify(data))
      }
      const heard = ({ data }) => end(data)
      const late = setTimeout(end, ${limit}, { error: 'no answer from the page' })
      messageManager.addMessageListener(${name}, heard)
      messageManager.loadFrameScript('data:,' + encodeURIComponent(${JSON.stringify(script)}), false)
    })`)
    return text(JSON.parse(text(answer, ['value'])), ['value'])
  }
  const read = (expression: string): Promise<string> =>
    inside(
      `Cu.evalInSandbox(${JSON.stringify(expression)},
        new Cu.Sandbox(content, { sandboxPrototype: content, wantXrays: false }))`,
      1000,
    )
  return {
    read,
    async click(element_, button = 'left') {
      const { x, y } = await middle(read, element_)
      const press = `{ button: ${button === 'left' ? 0 : 1}, clickCount: 1 }`
      await inside(
        `['mousedown', 'mouseup'].forEach((type) =>
          content.synthesizeMouseEvent(type, ${x}, ${y}, ${press}, {}))`,
        LIMIT / 2,
      )
    },
  }
}

export function firefoxPlaces(
  open: Browser['open'],
  run: (expression: string) => Promise<unknown>,
  id: string,
  base: string,
): Places {
  /** Waits until the element that `find` gives shows the file. */
  const page = async (find: string, file: string): Promise<View> => {
    const view = frameView(run, `(${find})`)
    await until(file, async () => {
      const shown = text(await run(`String((${find})?.currentURI?.spec)`), ['value'])
      if (shown !== `${base}${file}`) return undefined
      return (await view.read('document.readyState')) === 'complete' ? true : undefined
    })
    return view
  }
  const extension = `WebExtensionPolicy.getByID(${JSON.stringify(id)}).extension`
  return {
    async popup(file) {
      await (await open('options.html')).read('browser.action.openPopup()')
      // Firefox loads the page in a hidden panel and moves it to the one that opens.
      return page(
        `[...document.querySelectorAll('.webextension-popup-browser')]
          .find((e) => e.closest('panel')?.state === 'open')`,
        file,
      )
    },
    async sidePanel(file) {
      // `sidebarAction.open()` asks for a click of the user first, so the browser does here what the call does.
      await run(`${extension}.apiManager.global.sidebarActionFor(${extension}).open(window)`)
      return page(
        `SidebarController.browser.contentDocument.getElementById('webext-panels-browser')`,
        file,
      )
    },
    async devtools(title, file) {
      await run(`(async () => {
        const { require } = ChromeUtils.importESModule('resource://devtools/shared/loader/Loader.sys.mjs')
        const { gDevTools } = require('devtools/client/framework/devtools')
        gBrowser.selectedTab = gBrowser.addTrustedTab('about:blank')
        globalThis.fyrqoToolbox = await gDevTools.showToolboxForTab(gBrowser.selectedTab)
      })()`)
      const tool = `fyrqoToolbox.getAdditionalTools().find((t) => t.label === ${JSON.stringify(title)})`
      await until(`the panel ${title}`, async () =>
        text(await run(`String(Boolean(${tool}))`), ['value']) === 'true' ? true : undefined,
      )
      await run(`fyrqoToolbox.selectTool(${tool}.id).then(() => {})`)
      const frame = `fyrqoToolbox.doc.getElementById('toolbox-panel-iframe-' + ${tool}.id)`
      return page(`${frame}?.contentDocument.getElementById('webext-panels-browser')`, file)
    },
  }
}
