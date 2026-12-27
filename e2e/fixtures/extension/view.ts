/** What both browsers of `browsers.ts` share: the pages a test sees, and waiting for them. */
import { isRecord } from '../../../packages/fyrqo/src/config/guards.ts'

/** Milliseconds that anything here may take. */
export const LIMIT = 20_000

/** A page, wherever the browser shows it. */
export interface View {
  /** The value of an expression in the page, as text. A promise is waited for. */
  read: (expression: string) => Promise<string>
  /** A click in the middle of the element that the expression gives. */
  click: (element: string, button?: 'left' | 'middle') => Promise<void>
}

/** A tab with a page of the extension, or of a site. */
export interface Tab extends View {
  screenshot: (file: string) => Promise<void>
}

export interface Browser {
  /** Opens a page of the extension by the name of its file, or a site by its address. */
  open: (page: string) => Promise<Tab>
  /** The addresses of all tabs. */
  tabs: () => Promise<string[]>
  /** The page that the browser shows in a new tab. */
  newTab: () => Promise<View>
  /** The popup under the button in the toolbar, opened by the extension itself. */
  popup: (file: string) => Promise<View>
  /** The side panel (Firefox: the sidebar), opened. */
  sidePanel: (file: string) => Promise<View>
  /** The page of the panel with this title in the developer tools, once it is chosen there. */
  devtools: (title: string, file: string) => Promise<Pick<View, 'read'>>
  /** What the browser says against the manifest, refused, or an extension's page threw. */
  errors: () => Promise<string[]>
  close: () => Promise<void>
}

/** Sends a command to the browser and gives its answer. */
export type Send = (method: string, params: Record<string, unknown>) => Promise<unknown>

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
export async function middle(
  read: Tab['read'],
  element: string,
): Promise<{ x: number; y: number }> {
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

/** The text at a path of an answer. */
export const text = (value: unknown, path: readonly string[]): string => {
  let at = value
  for (const name of path) at = isRecord(at) ? at[name] : undefined
  if (typeof at !== 'string') throw new Error(`no ${path.join('.')} in ${JSON.stringify(value)}`)
  return at
}
