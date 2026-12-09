import { createRoot, effect, isSignal, untrack } from '@fyrqo/core'

type Value = unknown

/** Reads a binding value: calls functions and unwraps signals, tracking both. */
function read(value: Value): Value {
  while (typeof value === 'function' || isSignal(value)) {
    value =
      typeof value === 'function' ? (value as () => Value)() : (value as { value: Value }).value
  }
  return value
}

const reactive = (value: Value): boolean => typeof value === 'function' || isSignal(value)

/** Creates a cloner for a static HTML template. Parsing happens once, on first use. */
export function template(html: string, svg = false): () => Node {
  let node: Node | null = null
  return () => {
    if (!node) {
      const t = document.createElement('template')
      t.innerHTML = svg ? `<svg>${html}</svg>` : html
      const first = t.content.firstChild as Node
      node = svg ? (first.firstChild as Node) : first
    }
    return node.cloneNode(true)
  }
}

/** Calls a component without tracking, so its setup runs once. */
export function c<P>(component: (props: P) => Value, props: P): Value {
  return untrack(() => component(props))
}

function toNodes(value: Value, out: Node[], prev: Node[]): void {
  if (value == null || typeof value === 'boolean') return
  if (Array.isArray(value)) {
    for (const v of value) toNodes(v, out, prev)
    return
  }
  if (reactive(value)) {
    toNodes(read(value), out, prev)
    return
  }
  if (value instanceof Node) {
    if (value.nodeType === 11) out.push(...value.childNodes)
    else out.push(value)
    return
  }
  const text = String(value)
  const reuse = prev[out.length]
  if (reuse && reuse.nodeType === 3 && !out.includes(reuse)) {
    if ((reuse as Text).data !== text) (reuse as Text).data = text
    out.push(reuse)
  } else {
    out.push(document.createTextNode(text))
  }
}

function reconcile(parent: Node, value: Value, current: Node[], marker: Node | null): Node[] {
  const next: Node[] = []
  toNodes(value, next, current)
  const keep = new Set(next)
  for (const n of current) if (!keep.has(n) && n.parentNode === parent) parent.removeChild(n)
  let ref = marker
  for (let i = next.length - 1; i >= 0; i--) {
    const n = next[i] as Node
    if (n.parentNode !== parent || n.nextSibling !== ref) parent.insertBefore(n, ref)
    ref = n
  }
  return next
}

/** Inserts `value` into `parent` before `marker`, updating it when its signals change. */
export function insert(parent: Node, value: Value, marker: Node | null = null): void {
  if (reactive(value) || Array.isArray(value)) {
    let current: Node[] = []
    effect(() => {
      current = reconcile(parent, value, current, marker)
    })
  } else {
    reconcile(parent, value, [], marker)
  }
}

function classValue(v: Value): string | null | undefined {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    return Object.keys(v as Record<string, unknown>)
      .filter((k) => (v as Record<string, unknown>)[k])
      .join(' ')
  }
  return Array.isArray(v) ? v.filter(Boolean).join(' ') : (v as string | null | undefined)
}

function setAttr(el: Element, name: string, v: Value): void {
  if (name === 'class') v = classValue(v)
  // An object (or array) for a custom element is one of its properties: `<pm-chart data={rows}>`, as in Svelte and
  // React 19. Strings, numbers and booleans stay attributes.
  else if (v && typeof v === 'object' && el.localName.includes('-')) {
    ;(el as unknown as Record<string, unknown>)[name] = v
    return
  }
  // ARIA states are the words "true" and "false": `aria-pressed={false}` is a toggle that is off, not no toggle.
  if (typeof v === 'boolean' && name.startsWith('aria-')) v = String(v)
  if (v == null || v === false) el.removeAttribute(name)
  else el.setAttribute(name, v === true ? '' : String(v))
}

/** Binds an attribute. Functions and signals update it reactively. */
export function attr(el: Element, name: string, value: Value): void {
  if (reactive(value)) effect(() => setAttr(el, name, read(value)))
  else setAttr(el, name, value)
}

/** Binds a DOM property such as `value` or `checked`. */
export function prop(el: Element, name: string, value: Value): void {
  const set = (v: Value): void => {
    const target = el as unknown as Record<string, unknown>
    if (target[name] !== v) target[name] = name === 'value' && v == null ? '' : v
  }
  if (reactive(value)) effect(() => set(read(value)))
  else set(value)
}

/** Binds inline styles from a string or an object of properties. */
export function style(el: HTMLElement | SVGElement, value: Value): void {
  let prev: Record<string, unknown> = {}
  const set = (v: Value): void => {
    if (v == null || typeof v === 'string') {
      el.style.cssText = (v as string | null) ?? ''
      prev = {}
      return
    }
    const next = v as Record<string, unknown>
    for (const key in prev) if (!(key in next)) el.style.removeProperty(kebab(key))
    for (const key in next) {
      const val = next[key]
      if (val == null || val === false) el.style.removeProperty(kebab(key))
      else el.style.setProperty(kebab(key), String(val))
    }
    prev = next
  }
  if (reactive(value)) effect(() => set(read(value)))
  else set(value)
}

const kebab = (key: string): string =>
  key.startsWith('--') ? key : key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)

/** Adds a non-delegated event listener. */
export function on(el: Element, event: string, handler: EventListener): void {
  el.addEventListener(event, handler)
}

const PROPS = new Set([
  'value',
  'checked',
  'selected',
  'muted',
  'indeterminate',
  'innerHTML',
  'textContent',
])

/** Applies a props object to an element: events, refs, styles, properties and attributes. */
export function spread(el: HTMLElement, props: Record<string, unknown>): void {
  for (const key of Object.keys(props)) {
    if (key === 'children') {
      insert(el, () => props.children)
    } else if (key === 'ref') {
      ;(props.ref as (el: Element) => void)(el)
    } else if (/^on[A-Z]/.test(key)) {
      on(el, key.slice(2).toLowerCase(), props[key] as EventListener)
    } else if (!key.startsWith('client:')) {
      const name = key === 'className' ? 'class' : key === 'htmlFor' ? 'for' : key
      const value = () => props[key]
      if (name === 'style') style(el, value)
      else if (PROPS.has(name)) prop(el, name, value)
      else attr(el, name, value)
    }
  }
}

const registered = new Set<string>()

function dispatch(e: Event): void {
  const key = `$$${e.type}`
  let node = e.target as (Node & Record<string, unknown>) | null
  Object.defineProperty(e, 'currentTarget', { configurable: true, get: () => node })
  while (node) {
    const handler = node[key]
    if (typeof handler === 'function' && !(node as unknown as HTMLButtonElement).disabled) {
      handler.call(node, e)
      if (e.cancelBubble) return
    }
    node = (node.parentNode ??
      (node as unknown as ShadowRoot).host ??
      null) as unknown as typeof node
  }
}

/** Installs one document-level listener per event type for compiled `$$event` handlers. */
export function delegate(events: string[]): void {
  if (typeof document === 'undefined') return
  for (const name of events) {
    if (registered.has(name)) continue
    registered.add(name)
    document.addEventListener(name, dispatch)
  }
}

/** Renders `fn()` into `container`, replacing its content. Returns a disposer. */
export function render(fn: () => Value, container: Element): () => void {
  return createRoot((dispose) => {
    // Keep the server HTML if rendering fails, so the page stays usable.
    const before = [...container.childNodes]
    try {
      const view = untrack(fn)
      container.textContent = ''
      insert(container, view)
    } catch (e) {
      dispose()
      container.replaceChildren(...before)
      throw e
    }
    return () => {
      dispose()
      container.textContent = ''
    }
  })
}
