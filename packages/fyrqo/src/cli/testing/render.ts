import type { JSX } from '#core'
import { hydrate as hydrateDom, render as renderDom } from '#dom'
import { renderToString } from '#server/runtime'
import { importForServer } from './compile.ts'

/**
 * What a component renders to (a node, text, a list, a function of them). The DOM runtime takes `unknown` here;
 * the public `render` takes elements only, so a value that renders nothing is a type error.
 */
type Value = JSX.Element

/** A rendered component, with queries over what it rendered. */
export interface Rendered extends Queries {
  /** The element the component was rendered into (attached to `document.body`). */
  container: HTMLElement
  /** Removes it and disposes its effects. */
  unmount(): void
}

export interface Queries {
  /** The one element whose text is `text` (or matches it); throws when there is none or several. */
  getByText(text: string | RegExp): HTMLElement
  /** Every element whose own text is `text`. */
  queryAllByText(text: string | RegExp): HTMLElement[]
  /** The one element with the role (explicit, or implied by the tag) and accessible name; throws otherwise. */
  getByRole(role: string, options?: { name?: string | RegExp }): HTMLElement
  /** Every element with the role and name. */
  queryAllByRole(role: string, options?: { name?: string | RegExp }): HTMLElement[]
}

const IMPLIED: Record<string, (el: Element) => boolean> = {
  button: (el) =>
    el.tagName === 'BUTTON' || (el.tagName === 'INPUT' && /^(button|submit|reset)$/.test(type(el))),
  link: (el) => el.tagName === 'A' && el.hasAttribute('href'),
  heading: (el) => /^H[1-6]$/.test(el.tagName),
  textbox: (el) =>
    el.tagName === 'TEXTAREA' ||
    (el.tagName === 'INPUT' && /^(text|email|search|tel|url|)$/.test(type(el))),
  checkbox: (el) => el.tagName === 'INPUT' && type(el) === 'checkbox',
  radio: (el) => el.tagName === 'INPUT' && type(el) === 'radio',
  combobox: (el) => el.tagName === 'SELECT',
  list: (el) => el.tagName === 'UL' || el.tagName === 'OL',
  listitem: (el) => el.tagName === 'LI',
  img: (el) => el.tagName === 'IMG',
  form: (el) => el.tagName === 'FORM',
  dialog: (el) => el.tagName === 'DIALOG',
  status: (el) => el.tagName === 'OUTPUT',
}

function type(el: Element): string {
  return (el.getAttribute('type') ?? '').toLowerCase()
}

const matches = (text: string, want: string | RegExp): boolean =>
  typeof want === 'string' ? text.trim() === want : want.test(text)

/** The accessible name, as far as tests need it: `aria-label`, `aria-labelledby`, a `<label>`, `alt`, the text. */
function nameOf(el: Element): string {
  const label = el.getAttribute('aria-label')
  if (label) return label
  const by = el.getAttribute('aria-labelledby')
  if (by)
    return by
      .split(/\s+/)
      .map((id) => el.ownerDocument.getElementById(id)?.textContent ?? '')
      .join(' ')
  const id = el.getAttribute('id')
  const forLabel = id ? el.ownerDocument.querySelector(`label[for="${id}"]`) : null
  const wrapping = el.closest('label')
  if (forLabel ?? wrapping) return (forLabel ?? wrapping)?.textContent?.trim() ?? ''
  return el.getAttribute('alt') ?? el.getAttribute('title') ?? el.textContent?.trim() ?? ''
}

/** Queries over the elements inside `root`. */
export function within(root: Element): Queries {
  const all = (): HTMLElement[] => [...root.querySelectorAll<HTMLElement>('*')]
  const one = (found: HTMLElement[], what: string): HTMLElement => {
    const [first] = found
    if (found.length === 1 && first) return first
    throw new Error(
      `[fyrqo/test] ${found.length === 0 ? 'no element' : `${found.length} elements`} ${what}`,
    )
  }
  const queryAllByText = (text: string | RegExp): HTMLElement[] =>
    all().filter(
      (el) =>
        // Its own text: the innermost element that has it, not every ancestor.
        matches(el.textContent ?? '', text) &&
        ![...el.children].some((c) => matches(c.textContent ?? '', text)),
    )
  const queryAllByRole = (role: string, options: { name?: string | RegExp } = {}): HTMLElement[] =>
    all().filter(
      (el) =>
        (el.getAttribute('role') ?? (IMPLIED[role]?.(el) ? role : null)) === role &&
        (options.name === undefined || matches(nameOf(el), options.name)),
    )
  return {
    queryAllByText,
    getByText: (text) => one(queryAllByText(text), `with the text ${String(text)}`),
    queryAllByRole,
    getByRole: (role, options) =>
      one(
        queryAllByRole(role, options),
        `with the role ${role}${options?.name ? ` named ${String(options.name)}` : ''}`,
      ),
  }
}

const mounted = new Set<() => void>()

/**
 * Renders a component in the test's DOM (`fyrqo/test/dom`): `render(<Counter start={2} />)`. Its signals are
 * live: change one, or `user.click` a button, and the DOM follows.
 */
export function render(ui: Value | (() => Value)): Rendered {
  const container = document.createElement('div')
  document.body.append(container)
  // A function is a reactive value: the runtime calls it and follows what it reads.
  const dispose = renderDom(() => ui, container)
  const unmount = (): void => {
    dispose()
    container.remove()
    mounted.delete(unmount)
  }
  mounted.add(unmount)
  return { container, unmount, ...within(container) }
}

/** Unmounts everything `render` mounted (for an `afterEach`). */
export function cleanup(): void {
  for (const unmount of [...mounted]) unmount()
}

/** The server HTML of the export `name` of `file`; an island comes inside its `<fyrqo-island>`. */
async function serverHtml(
  file: string,
  name: string,
  props: Record<string, unknown>,
): Promise<string> {
  const component = (await importForServer(file))[name]
  if (typeof component !== 'function') throw new Error(`[fyrqo/test] ${file} has no export ${name}`)
  return renderToString(() => component(props), {
    resolveIsland: (id) => `/${id}`,
    islands: [],
    dev: true,
  })
}

/**
 * The HTML the server renders for the export `name` of `file` with `props`, the module compiled as the server
 * build compiles it. For an island, what is inside its `<fyrqo-island>`.
 */
export async function html(
  file: string,
  name: string,
  props: Record<string, unknown> = {},
): Promise<string> {
  const out = await serverHtml(file, name, props)
  const host = document.createElement('div')
  host.innerHTML = out
  return host.querySelector('fyrqo-island')?.innerHTML ?? out
}

/**
 * Renders the export `name` of `file` on the server, puts the HTML in the DOM, then hydrates it with the browser
 * build of the same module, as a page does: a mismatch between the two shows here.
 */
export async function hydrate(
  file: string,
  name: string,
  props: Record<string, unknown> = {},
): Promise<Rendered> {
  const page = document.createElement('div')
  page.innerHTML = await serverHtml(file, name, props)
  const island = page.querySelector<HTMLElement>('fyrqo-island')
  const container = document.createElement('div')
  container.innerHTML = (island ?? page).innerHTML
  document.body.append(container)
  // The children of an island are in its HTML. Its code gets only what the server says about them.
  const { children }: { children?: unknown } = JSON.parse(island?.dataset.p ?? '{}')
  const own = children ? { ...props, children } : props
  const browser: unknown = await import(file)
  const component: unknown =
    browser && typeof browser === 'object'
      ? (Reflect.get(browser, `__fi_${name}`) ?? Reflect.get(browser, name))
      : undefined
  if (typeof component !== 'function') throw new Error(`[fyrqo/test] ${file} has no export ${name}`)
  const dispose = hydrateDom(() => component(own), container)
  const unmount = (): void => {
    dispose()
    container.remove()
    mounted.delete(unmount)
  }
  mounted.add(unmount)
  return { container, unmount, ...within(container) }
}

const settle = async (): Promise<void> => {
  // Effects run after the batch; resources and transitions a task later.
  await Promise.resolve()
  await new Promise((r) => setTimeout(r, 0))
}

/** What a person does, each step settled (effects run) before it returns. */
export const user = {
  async click(el: Element): Promise<void> {
    if (el instanceof HTMLElement) {
      el.focus()
      el.click()
    } else el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await settle()
  },
  /** Types `text` into a field, one `input` event per character, then `change`. */
  async type(el: Element, text: string): Promise<void> {
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement))
      throw new Error('[fyrqo/test] user.type needs an <input> or a <textarea>')
    el.focus()
    for (const ch of text) {
      el.value += ch
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: ch }))
    }
    el.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()
  },
  /** Clears a field. */
  async clear(el: Element): Promise<void> {
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement))
      throw new Error('[fyrqo/test] user.clear needs an <input> or a <textarea>')
    el.value = ''
    el.dispatchEvent(new InputEvent('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()
  },
  /** Chooses an option of a `<select>` by value. */
  async select(el: Element, value: string): Promise<void> {
    if (!(el instanceof HTMLSelectElement))
      throw new Error('[fyrqo/test] user.select needs a <select>')
    el.value = value
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()
  },
  /** Presses a key on the focused element (or `el`). */
  async keyboard(key: string, el: Element | null = document.activeElement): Promise<void> {
    const target = el ?? document.body
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
    target.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true }))
    await settle()
  },
  /** Submits a form (with `submitter`, the button that sent it). */
  async submit(form: HTMLFormElement, submitter?: HTMLElement): Promise<void> {
    form.dispatchEvent(
      new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: submitter ?? null }),
    )
    await settle()
  },
}
