import { DISPATCH_KEY } from '#config/keys'
import { booleanText, cssProperty, delegated } from '#config/text'
import {
  createRoot,
  effect,
  getOwner,
  isSignal,
  onCleanup,
  type ReadonlySignal,
  runWithOwner,
  untrack,
} from '#core'
import { trustedHTML } from './trusted.ts'

type Value = unknown

const reactive = (value: Value): value is (() => Value) | ReadonlySignal<Value> =>
  typeof value === 'function' || isSignal(value)

/** Reads a binding value: calls functions and unwraps signals, tracking both. */
function read(value: Value): Value {
  while (reactive(value)) value = typeof value === 'function' ? value() : value.value
  return value
}

/** Raw text elements cannot contain hydration markers. Read the entire child list as a single binding. */
export function text(value: Value): string {
  const v = read(value)
  return Array.isArray(v)
    ? v.map(text).join('')
    : v == null || typeof v === 'boolean'
      ? ''
      : String(v)
}

function bindValue(value: Value, set: (next: Value) => void): void {
  if (reactive(value)) effect(() => set(read(value)))
  else set(value)
}

/*
 * Hydration. Inside an island the server wraps every dynamic child in `<!--[-->…<!--]-->`. While
 * an island hydrates, `cursor` is set: templates then adopt the server's nodes instead of cloning,
 * and each `insert` claims the nodes of its region in order (like Solid's and Svelte's claiming).
 * A template's nodes are claimed when they are inserted, not when the JSX runs, because JSX is a
 * value that may be created before (or without) its place: until then it is a function that
 * claims them, run in the owner the JSX was created in.
 */

/** The region being claimed: the next server node and the node the region ends before. */
let cursor: { next: Node | null; stop: Node | null } | null = null
/** Set when the server HTML did not match, even if an error boundary caught the error. */
let failed = false

function mismatch(): never {
  failed = true
  throw new Error('hydration mismatch')
}

const isMark = (n: Node | null, data: string): boolean =>
  n?.nodeType === 8 && (n as Comment).data === data

/** Steps from a region's `<!--[-->` to its `<!--]-->`; other nodes are returned as they are. */
function skip(n: Node | null): Node | null {
  if (isMark(n, '[')) while (n && !isMark(n, ']')) n = n.nextSibling
  return n
}

/** Whether server node `s` has the static structure of template node `t` (regions skipped). */
function same(t: Node, s: Node | null): boolean {
  if (s?.nodeType !== t.nodeType || (t as Element).localName !== (s as Element).localName)
    return false
  let tc = t.firstChild
  // No children in the template: a sole dynamic child, or `innerHTML`.
  if (!tc) return true
  let sc: Node | null = s.firstChild
  for (; tc; tc = tc.nextSibling, sc = (sc as Node).nextSibling) {
    sc = skip(sc)
    if (!same(tc, sc)) return false
  }
  // A dynamic last child has no `<!>` in the template: only its region may follow.
  return !sc || (isMark(sc, '[') && !skip(sc)?.nextSibling)
}

/**
 * The node at a template child-index `path` below `node`. In server HTML a dynamic child's region
 * counts as one node, its `<!--]-->`, which stands where the template has its `<!>`.
 */
export function n(node: Node, ...path: number[]): Node {
  for (let i of path) {
    let c = skip(node.firstChild)
    while (c && i--) c = skip(c.nextSibling)
    node = c ?? mismatch()
  }
  return node
}

/**
 * Creates a template from static HTML, parsed once on first use. Calling it returns a copy, after
 * running `bind` on it; while an island hydrates, a function that claims the matching server nodes
 * where the value is inserted.
 */
export function template(
  html: string,
  svg = false,
): (bind?: (el: Node) => void) => Node | (() => Node) {
  let node: Node | null = null
  return (bind) => {
    if (!node) {
      const t = document.createElement('template')
      t.innerHTML = trustedHTML(svg ? `<svg>${html}</svg>` : html)
      const first = t.content.firstChild as Node
      node = svg ? (first.firstChild as Node) : first
    }
    const source = node
    const make = (): Node => {
      const c = cursor
      let el: Node
      if (c) {
        // The stop is a `<!--]-->` (or the end), which `same` never matches.
        if (!same(source, c.next)) mismatch()
        el = c.next as Node
        c.next = el.nextSibling
      } else {
        // Import into the active document so defined custom elements upgrade before property bindings run.
        el = document.importNode(source, true)
      }
      bind?.(el)
      return el
    }
    if (!cursor) return make()
    const owner = getOwner()
    let el: Node | undefined
    return () => {
      el ??= runWithOwner(owner, () => untrack(make))
      return el
    }
  }
}

/** Calls a component without tracking, so its setup runs once. */
export function c<P>(component: (props: P) => Value, props: P): Value {
  return untrack(() => component(props))
}

/** A static slot already owns its complete region. Claim it without visiting or retaining its nodes. */
export function staticSlot(): void {
  if (cursor) cursor.next = cursor.stop
}

function toNodes(value: Value, out: Node[], prev: Node[]): void {
  value = read(value)
  if (value == null || typeof value === 'boolean') return
  if (Array.isArray(value)) {
    for (const v of value) toNodes(v, out, prev)
    return
  }
  if (value instanceof Node) {
    if (value.nodeType === 11) out.push(...value.childNodes)
    else out.push(value)
    return
  }
  const text = String(value)
  const c = cursor
  // Claiming: the server's text node, split where it merged adjacent texts, patched if it differs.
  let t = (c ? text && c.next !== c.stop && c.next : prev[out.length]) as Text | null
  if (t?.nodeType === 3 && !out.includes(t)) {
    if (c) {
      if (t.data !== text && t.data.startsWith(text)) t.splitText(text.length)
      c.next = t.nextSibling
    }
    if (t.data !== text) t.data = text
  } else t = document.createTextNode(text)
  out.push(t)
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
  let current: Node[] = []
  // Hydrating: claim the server nodes of this child's region on the first run. The region ends
  // at `marker` (or a trailing `<!--]-->`, which then stays the marker) and starts after its
  // `<!--[-->`; without either, it is all of `parent` (an island's root).
  let claim: { next: Node | null; stop: Node | null } | null = null
  if (cursor) {
    const last = parent.lastChild
    marker ??= isMark(last, ']') ? last : null
    claim = { next: parent.firstChild, stop: marker }
    if (marker) {
      let open = marker.previousSibling
      while (open && !isMark(open, '[')) open = open.previousSibling
      claim.next = (open ?? mismatch()).nextSibling
    }
  }
  const run = (): void => {
    const outer = cursor
    cursor = claim
    try {
      current = reconcile(parent, value, current, marker)
      if (claim && claim.next !== marker) mismatch()
    } finally {
      cursor = outer
      claim = null
    }
  }
  if (reactive(value) || Array.isArray(value)) effect(run)
  else run()
}

function classValue(v: Value): string | null | undefined {
  if (Array.isArray(v)) return v.filter(Boolean).join(' ')
  if (v && typeof v === 'object')
    return Object.keys(v)
      .filter((k) => Reflect.get(v, k))
      .join(' ')
  return v as string | null | undefined
}

function setAttr(el: Element, name: string, v: Value): void {
  if (name === 'class') v = classValue(v)
  // An object (or array) for a custom element is one of its properties: `<pm-chart data={rows}>`, as in Svelte and
  // React 19. Strings, numbers and booleans stay attributes.
  else if (v && typeof v === 'object' && el.localName.includes('-')) {
    Reflect.set(el, name, v)
    return
  }
  // ARIA states are the words "true" and "false": `aria-pressed={false}` is a toggle that is off, not no toggle.
  if (typeof v === 'boolean' && booleanText(name)) v = String(v)
  if (v == null || v === false) el.removeAttribute(name)
  else {
    // Unchanged values are not written again (hydration sets every binding once).
    const s = v === true ? '' : String(v)
    if (el.getAttribute(name) !== s) el.setAttribute(name, s)
  }
}

/** Binds an attribute. Functions and signals update it reactively. */
export function attr(el: Element, name: string, value: Value): void {
  bindValue(value, (v) => setAttr(el, name, v))
}

/** Binds a DOM property such as `value` or `checked`. */
export function prop(el: Element, name: string, value: Value): void {
  if (name === 'value' && el.localName === 'select' && 'options' in el) {
    let values: Set<string>
    const apply = () => {
      for (const option of el.querySelectorAll('option')) {
        const selected = values.has(option.value)
        if (option.selected !== selected) option.selected = selected
        if (selected && !el.hasAttribute('multiple')) break
      }
    }
    bindValue(value, (v) => {
      values = new Set((Array.isArray(v) ? v : [v ?? '']).map(String))
      apply()
    })
    // Choices can arrive later than the binding, for example in a list filled by a resource.
    if (getOwner() && typeof MutationObserver !== 'undefined') {
      const observer = new MutationObserver(apply)
      observer.observe(el, { childList: true, subtree: true, attributeFilter: ['value'] })
      onCleanup(() => observer.disconnect())
    }
    return
  }
  // Preserve edits made before the island hydrated.
  let keep =
    !!cursor &&
    (name === 'innerHTML' ||
      (name === 'value' && el.localName === 'textarea') ||
      (name === 'textContent' && (el.localName === 'script' || el.localName === 'style')))
  bindValue(value, (v) => {
    if (name === 'value' && v == null) v = ''
    if (!keep && Reflect.get(el, name) !== v) Reflect.set(el, name, v)
    keep = false
  })
}

/** Binds inline styles from a string or an object of properties. */
export function style(el: HTMLElement | SVGElement, value: Value): void {
  let prev: Record<string, unknown> = {}
  bindValue(value, (v) => {
    let next: Record<string, unknown> = {}
    if (v == null || typeof v === 'string') {
      // Unchanged text is not written again (hydration sets every binding once): writing it is a change to the
      // element all the same, which a MutationObserver reports and the browser recalculates styles for.
      const text = v || ''
      if ((el.getAttribute('style') || '') !== text) el.style.cssText = text
    } else {
      next = v as Record<string, unknown>
      // An empty value removes the property (CSSOM `setProperty`).
      for (const key in prev) if (!(key in next)) el.style.setProperty(cssProperty(key), '')
      for (const key in next) {
        const val = next[key]
        const property = cssProperty(key)
        const text = val == null || val === false ? '' : String(val)
        const priority = /!important\s*$/i.test(text) ? 'important' : ''
        const css = priority ? text.replace(/\s*!important\s*$/i, '') : text
        if (
          el.style.getPropertyValue(property) !== css ||
          el.style.getPropertyPriority(property) !== priority
        )
          el.style.setProperty(property, css, priority)
      }
    }
    prev = next
  })
}

/** Adds a non-delegated event listener. */
export function on(el: Element, event: string, handler: EventListener): void {
  el.addEventListener(event, handler)
}

const PROPS = /^(?:value|checked|selected|muted|indeterminate|innerHTML|textContent|innerText)$/

/** Applies a props object to an element: events, refs, styles, properties and attributes. */
export function spread(
  el: HTMLElement,
  props: Record<string, unknown> | null | undefined,
  ownChildren = false,
): void {
  if (props == null) return
  for (const key of Object.keys(props)) {
    if (ownChildren && /^(?:children|textContent|innerText|innerHTML)$/.test(key)) continue
    if (key === 'children') {
      insert(el, () => props.children)
    } else if (key === 'ref') {
      if (typeof props.ref === 'function') props.ref(el)
    } else if (/^on[A-Z:]/.test(key)) {
      const event = key[2] === ':' ? key.slice(3) : key.slice(2).toLowerCase()
      // As the compiler writes a handler that stands alone: one order, one `stopPropagation()` for all of them.
      if (delegated(event)) {
        Reflect.set(el, `$$${event}`, props[key])
        delegate([event])
      } else on(el, event, props[key] as EventListener)
    } else if (!key.startsWith('client:') && !/^on.|[\s"'<>/=\p{Cc}]|^$/iu.test(key)) {
      // Not `onclick: "…"` (script from data) nor a name no attribute has, as on the server (ssrSpread).
      const name = key === 'className' ? 'class' : key === 'htmlFor' ? 'for' : key
      const value = () => props[key]
      if (name === 'style') style(el, value)
      else if (PROPS.test(name)) prop(el, name, value)
      else attr(el, name, value)
    }
  }
}

function dispatch(e: Event): void {
  // biome-ignore lint/style/useTemplate: the runtime compresses 3 B smaller with it (the size budget).
  const key = '$$' + e.type
  // Not `e.target`: for an event from inside an open shadow root that is the host, here on the document.
  let node: unknown = e.composedPath()[0]
  Object.defineProperty(e, 'currentTarget', { configurable: true, get: () => node })
  while (node instanceof Node) {
    const handler: unknown = Reflect.get(node, key)
    if (typeof handler === 'function' && !Reflect.get(node, 'disabled')) {
      handler.call(node, e)
      if (e.cancelBubble) return
    }
    node = node.parentNode ?? Reflect.get(node, 'host') ?? null
  }
}

const isListener = (value: unknown): value is EventListener => typeof value === 'function'

/**
 * Development only: a live update loads this module again. All copies use the first one's dispatcher, or a handler
 * would run once for each of them.
 */
function shared(): EventListener {
  const first: unknown = Reflect.get(document, DISPATCH_KEY)
  if (isListener(first)) return first
  Reflect.set(document, DISPATCH_KEY, dispatch)
  return dispatch
}

/** Installs one document-level listener per event type for `$$event` handlers. */
export function delegate(events: string[]): void {
  if (typeof document === 'undefined') return
  // EventTarget already deduplicates the same listener and capture flag on this document.
  for (const name of events)
    document.addEventListener(name, import.meta.env.DEV ? shared() : dispatch)
}

/** Renders `fn()` into `container`, replacing its content. Returns a disposer. */
export function render(fn: () => Value, container: Element): () => void {
  return mount(fn, container, false)
}

/**
 * Hydrates `container`: adopts the server-rendered DOM inside it as the output of `fn()`, binding
 * events and effects to the existing nodes. If the DOM does not match, dispatches `fyrqo:mismatch`
 * on `container` and renders `fn()` from scratch instead. Returns a disposer.
 */
export function hydrate(fn: () => Value, container: Element): () => void {
  try {
    return mount(fn, container, true)
  } catch (error) {
    container.dispatchEvent(new CustomEvent('fyrqo:mismatch', { bubbles: true, detail: error }))
    return render(fn, container)
  }
}

function mount(fn: () => Value, container: Element, claim: boolean): () => void {
  return createRoot((dispose) => {
    // Keep the server HTML if rendering fails, so the page stays usable.
    const before = [...container.childNodes]
    const outer = cursor
    // Any cursor makes JSX wait to be claimed; the root `insert` claims the whole container.
    cursor = claim ? { next: null, stop: null } : null
    failed = false
    try {
      const view = untrack(fn)
      if (!claim) container.textContent = ''
      insert(container, view)
      if (failed) mismatch()
    } catch (e) {
      dispose()
      container.replaceChildren(...before)
      throw e
    } finally {
      cursor = outer
    }
    return () => {
      dispose()
      container.textContent = ''
    }
  })
}
