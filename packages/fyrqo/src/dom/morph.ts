/**
 * Morphs the live DOM into a newly fetched page, touching only what differs.
 *
 * Unchanged nodes are kept as they are, so their state survives: scroll positions, focus,
 * open `<details>`, CSS animations, and live islands. Islands are compared by their chunk,
 * export and props; an island whose inputs did not change is never re-rendered.
 * Elements marked `data-persist` are always kept, and their children are left alone.
 *
 * What the visitor typed or chose in a field, and a `<details>` or `<dialog>` they opened or closed, is theirs
 * for as long as the server sends the same thing for it. Once the server sends something else (another default,
 * a form that goes to another record, `open` where there was none), the element shows what the server sent.
 * A field's record is its form owner's, wherever it is in the page (`form="…"`), and a form-associated custom
 * element (`ElementInternals`) of another record is replaced: it keeps its value where the morph cannot reach it.
 *
 * A custom element that is defined (a component library's `<pm-tabs>`) runs its own attributes and children: it
 * sets roles, states and slots on itself and on what is inside it. While the server sends the same markup for it,
 * it is left as it is, like an island; once the server sends other markup, it is replaced, and starts from that.
 */

const ISLAND = 'FYRQO-ISLAND'
const ISLAND_ATTRS = ['data-c', 'data-e', 'data-p', 'data-s']

const isElement = (n: Node): n is Element => n.nodeType === 1

/**
 * An attribute, read past the element's own properties: a form's are its fields' (`form.id` is the field named
 * `id`, `form.action` the one named `action`).
 * @internal
 */
export const attr = (el: Element, name: string): string | null =>
  Element.prototype.getAttribute.call(el, name)
const idOf = (n: Node): string | null => (isElement(n) ? attr(n, 'id') : null)

/** The elements `selector` matches in the tree `el` is in: the page, a fetched page, or a tree of its own. */
function all(el: Element, selector: string): Element[] {
  const root = el.getRootNode()
  return [
    ...(root instanceof Element || root instanceof DocumentFragment
      ? root
      : el.ownerDocument
    ).querySelectorAll(selector),
  ]
}

/** A control's form owner (HTML): the form its `form` attribute names, or else the form it is in. */
const owner = (el: Element): Element | null => {
  const id = attr(el, 'form')
  return id === null
    ? el.closest('form')
    : (all(el, 'form').find((f) => attr(f, 'id') === id) ?? null)
}

/** A form-associated custom element: its value lives in the element, sent through `ElementInternals`. */
const custom = (el: Element): boolean =>
  Reflect.get(customElements.get(el.localName) ?? {}, 'formAssociated') === true

/**
 * The markup the server sent for each custom element in the page, as it came: once defined, the element changes its
 * own attributes and children, so the page no longer says what it was sent.
 */
const sent = new WeakMap<Element, string>()

/** A custom element of the page's own (Fyrqo's are `fyrqo-*`), defined or not. */
const own = (el: Element): boolean =>
  el.localName.includes('-') && !el.localName.startsWith('fyrqo-')

/** Elements the morph must know the server's last word about: the live element cannot say (see `served`). */
const TRACKED = 'details,dialog,form'

/**
 * What the server last sent for a `<details>` or `<dialog>` (`open` or nothing) and for a `<form>` (where it
 * goes, and the hidden fields it carries). The element itself cannot say: its `open` is the visitor's by now,
 * and a form without an `action` goes to whatever page is current.
 * @internal
 */
export const served = new WeakMap<Element, string>()

const said = (el: Element): string =>
  el.tagName === 'FORM'
    ? new URL(attr(el, 'action') ?? '', location.href).href +
      // Its hidden fields, inside it or tied to it from elsewhere in the page (`form="…"`).
      all(el, 'input[type=hidden]')
        .filter((h) => owner(h) === el)
        .map((h) => `\n${attr(h, 'name')}=${attr(h, 'value')}`)
    : el.hasAttribute('open')
      ? 'open'
      : ''

/**
 * Notes what the server sent for the elements new to the page, while they still are as it sent them.
 * @internal
 */
export function remember(): void {
  for (const el of document.querySelectorAll(TRACKED)) if (!served.has(el)) served.set(el, said(el))
  for (const el of document.querySelectorAll('*'))
    if (own(el) && !sent.has(el)) sent.set(el, el.outerHTML)
}

/**
 * A field's name, type and the value the server sent for it: another of any makes it another field. Read from
 * the markup, where the server wrote them (what the visitor typed or chose is not there).
 */
const field = (el: Element): string =>
  // As JSON: a `value` the server did not send is not the empty one (a checkbox sends `on` for the first).
  JSON.stringify(['name', 'type', 'value', 'checked'].map((k) => el.getAttribute(k))) +
  (el instanceof HTMLSelectElement
    ? [...el.options].map((o) => o.value + o.hasAttribute('selected')).join()
    : el.tagName === 'TEXTAREA'
      ? el.textContent
      : '')

/** Inside a form the server changed (it goes elsewhere, or carries other hidden fields): another record's. */
let another = false
/** The forms of the page that now hold another record. */
let changed = new WeakSet<Element>()
/**
 * Fields tied to a form by `form="…"`, each with what the server sent and the form it had: their form may come
 * later in the page, so they are looked at once all of it is morphed.
 */
let tied: [Element, Element, Element | null][] = []

/** Whether `a` can be updated into `b` (instead of being replaced). */
function compatible(a: Node, b: Node): boolean {
  if (a.nodeType !== b.nodeType) return false
  if (!isElement(a)) return true
  const e = b as Element
  if (a.tagName !== e.tagName || idOf(a) !== idOf(e)) return false
  if (a.tagName === ISLAND)
    return ISLAND_ATTRS.every((k) => a.getAttribute(k) === e.getAttribute(k))
  if (a.hasAttribute('data-persist'))
    return a.getAttribute('data-persist') === e.getAttribute('data-persist')
  return true
}

/**
 * The inline module scripts navigation has run, by their text. One is not run again: like a module from a URL the
 * document has loaded, it is the same module, and the browser keeps the record of every inline module it runs until
 * the page closes (Chromium: about 1 KB each), so running the island loader again on every visit to a page with
 * islands would grow the page without end. (The page's own, which the browser ran, can run once more: one each.)
 */
const modules = new Set<string>()

/** Whether `script` is an inline module navigation has run; notes it as run. */
function ranBefore(script: Element): boolean {
  if (script.getAttribute('type') !== 'module' || script.hasAttribute('src')) return false
  const text = script.textContent ?? ''
  const ran = modules.has(text)
  modules.add(text)
  return ran
}

/**
 * Imports a node from the fetched document; scripts in it are recreated so they run, but an inline module the
 * document has run stays the imported copy, which does not run.
 */
function adopt(node: Node): Node {
  const copy = document.importNode(node, true)
  if (isElement(node) && isElement(copy)) {
    // What the server sent for the custom elements in it, noted on their copies (the same tree) before they run.
    const copies = [copy, ...copy.querySelectorAll('*')]
    for (const [i, el] of [node, ...node.querySelectorAll('*')].entries()) {
      const to = copies[i]
      if (to && own(el)) sent.set(to, el.outerHTML)
    }
  }
  if (isElement(copy)) {
    const scripts = copy.tagName === 'SCRIPT' ? [copy] : [...copy.querySelectorAll('script')]
    for (const old of scripts) {
      if (ranBefore(old)) continue
      const fresh = document.createElement('script')
      for (const attr of old.attributes) fresh.setAttribute(attr.name, attr.value)
      fresh.textContent = old.textContent
      if (old === copy) return fresh
      old.replaceWith(fresh)
    }
  }
  return copy
}

/** Makes `a`'s attributes those of `b`, apart from the one named `skip`. */
function syncAttributes(a: Element, b: Element, skip = ''): void {
  for (const { name } of [...a.attributes])
    if (name !== skip && !b.hasAttribute(name)) a.removeAttribute(name)
  for (const { name, value } of b.attributes)
    if (name !== skip && a.getAttribute(name) !== value) a.setAttribute(name, value)
}

/** Snapshot scrollers in one read phase. Never force a fresh layout after each custom element replacement. */
function scrolls(parent: Element): () => void {
  const kept: [Element, number, number][] = []
  const seen = new Set<Element>()
  for (const el of parent.querySelectorAll('*')) {
    if (!own(el)) continue
    for (
      let box = el.parentElement;
      box && box !== document.scrollingElement && !seen.has(box);
      box = box.parentElement
    ) {
      seen.add(box)
      const { scrollLeft, scrollTop } = box
      if (scrollLeft || scrollTop) kept.push([box, scrollLeft, scrollTop])
    }
  }
  return () => {
    for (const [box, left, top] of kept)
      if (box.isConnected) box.scrollTo({ left, top, behavior: 'instant' })
  }
}

function replace(a: Element, b: Element): Node {
  const fresh = adopt(b)
  a.replaceWith(fresh)
  return fresh
}

/** Gives a field back the default the server sent: what the visitor typed or chose there goes. */
function clear(a: Element): void {
  if (a instanceof HTMLSelectElement)
    for (const o of a.options) o.selected = o.hasAttribute('selected')
  else if (a instanceof HTMLTextAreaElement) a.value = a.defaultValue
  else if (a instanceof HTMLInputElement) {
    const type = a.type
    if (type === 'checkbox' || type === 'radio') a.checked = a.defaultChecked
    // A file input takes no value but the empty one, which drops the files chosen. Hidden fields and buttons
    // have no value of their own: theirs is the attribute, and writing it would add one where there was none.
    else if (!/^(hidden|submit|image|reset|button)$/.test(type))
      a.value = type === 'file' ? '' : a.defaultValue
  }
}

function update(a: Node, b: Node): Node {
  if (!isElement(a) || !isElement(b)) {
    if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue
    return a
  }
  // Same island, same inputs: leave the live component alone. Same for `data-persist`.
  if (a.tagName === ISLAND || a.hasAttribute('data-persist')) return a
  // Tied to a form elsewhere in the page: its record is that form's, known once the page is morphed.
  const elsewhere = attr(a, 'form') !== null || attr(b, 'form') !== null
  if (another && !elsewhere && custom(a)) return replace(a, b)
  const outer = another
  let skip = ''
  if (a.matches(TRACKED)) {
    const now = said(b)
    const same = (served.get(a) ?? said(a)) === now
    served.set(a, now)
    if (a.tagName === 'FORM') {
      another = !same
      if (!same) changed.add(a)
    }
    // `open` is the visitor's while the server sends what it sent before, and the server's once it changes.
    else if (same) skip = 'open'
  }
  // Form fields: the attributes (and a textarea's text) are the default. What the visitor typed or chose stays
  // unless the server changed the default, or the form: the value on screen would be sent for another record.
  const reset = (another && !elsewhere) || field(a) !== field(b)
  if (elsewhere) tied.push([a, b, owner(a)])
  // A defined custom element: left as it is while the server sends what it sent before, else started again.
  if (own(a) && customElements.get(a.localName))
    return (sent.get(a) ?? a.outerHTML) === b.outerHTML ? a : replace(a, b)
  syncAttributes(a, b, skip)
  morphChildren(a, b)
  another = outer
  if (reset) clear(a)
  return a
}

/** Morphs the children of `parent` into those of `next`. */
export function morphChildren(parent: Node, next: Node): void {
  const old = [...parent.childNodes]
  const used = new Set<Node>()
  const byId = new Map<string, Element>()
  for (const n of old) {
    const id = idOf(n)
    if (isElement(n) && id) byId.set(id, n)
  }
  let cursor = 0
  let ref: Node | null = parent.firstChild
  for (const b of [...next.childNodes]) {
    let match: Node | undefined
    const id = idOf(b)
    if (isElement(b) && b.tagName === 'SCRIPT') {
      // By what it is, wherever it was: a script that only moved (another one was put before it) must not
      // run a second time, and one that is new or changed is added, so it runs.
      // (Its text and `src` say what it is; its nonce is new with every page.)
      match = old.find(
        (o) =>
          !used.has(o) &&
          isElement(o) &&
          o.tagName === 'SCRIPT' &&
          o.textContent === b.textContent &&
          o.getAttribute('src') === b.getAttribute('src'),
      )
    } else if (id) {
      const candidate = byId.get(id)
      if (candidate && !used.has(candidate) && compatible(candidate, b)) match = candidate
    } else {
      // The next unused old node that fits, looking ahead a few nodes.
      for (let j = cursor; j < old.length && j < cursor + 8; j++) {
        const o = old[j] as Node
        if (used.has(o) || idOf(o)) continue
        if (compatible(o, b)) {
          match = o
          cursor = j + 1
          break
        }
      }
    }
    let node: Node
    if (match) {
      used.add(match)
      if (match !== ref) parent.insertBefore(match, ref)
      node = update(match, b)
    } else {
      node = adopt(b)
      parent.insertBefore(node, ref)
    }
    ref = node.nextSibling
  }
  for (const n of old) {
    if (used.has(n) || !n.parentNode) continue
    // Nodes added by scripts (announcers, overlays) opt out of removal.
    if (isElement(n) && n.hasAttribute('data-fyrqo-keep')) continue
    n.parentNode.removeChild(n)
  }
}

/** Morphs `current` (an element in the page) into `next` (from a fetched document). */
export function morph(current: Element, next: Element): void {
  const restore = scrolls(current)
  changed = new WeakSet()
  tied = []
  syncAttributes(current, next)
  morphChildren(current, next)
  // A field tied to a form that is another one now, or holds another record: it is that record's.
  for (const [a, b, before] of tied) {
    const now = owner(a)
    if (now !== before || (now && changed.has(now))) {
      if (custom(a)) replace(a, b)
      else clear(a)
    }
  }
  tied = []
  remember()
  restore()
  queueMicrotask(restore)
  requestAnimationFrame(restore)
}

/**
 * Updates `<head>` to the fetched page's, in its order (equal-precedence CSS depends on it): new
 * tags added, gone ones removed, kept ones untouched unless they must move.
 */
export function mergeHead(next: Document): void {
  const head = document.head
  // Tags the next page has: `null` until one in the page is kept for it.
  const kept = new Map<string, Element | null>()
  // Browsers hide nonce content attributes after insertion. Compare only scripts with equal effective nonces.
  const identity = (el: Element) =>
    el instanceof HTMLScriptElement && el.hasAttribute('nonce')
      ? el.outerHTML.replace(/ nonce="[^"]*"/, ' nonce=""') + (el.nonce || el.getAttribute('nonce'))
      : el.outerHTML
  for (const el of next.head.children) kept.set(identity(el), null)
  for (const el of [...head.children]) {
    const key = identity(el)
    if (kept.get(key) === null) kept.set(key, el)
    else if (!el.hasAttribute('data-fyrqo-keep')) el.remove()
  }
  let prev: Element | null = null
  for (const want of next.head.children) {
    const key = identity(want)
    let el = kept.get(key)
    kept.delete(key)
    if (!el) {
      if (want.tagName === 'SCRIPT' && !ranBefore(want)) {
        el = document.createElement('script')
        for (const a of want.attributes) el.setAttribute(a.name, a.value)
        el.textContent = want.textContent
      } else el = document.importNode(want, true)
    }
    // Only what is out of place moves (rarely: two pages sharing styles in a different order).
    const ref: Element | null = prev ? prev.nextElementSibling : head.firstElementChild
    if (el !== ref) head.insertBefore(el, ref)
    prev = el
  }
  if (document.title !== next.title) document.title = next.title
}
