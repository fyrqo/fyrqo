/**
 * Morphs the live DOM into a newly fetched page, touching only what differs.
 *
 * Unchanged nodes are kept as they are, so their state survives: scroll positions, focus,
 * open `<details>`, CSS animations, and live islands. Islands are compared by their chunk,
 * export and props; an island whose inputs did not change is never re-rendered.
 * Elements marked `data-persist` are always kept, and their children are left alone.
 */

const ISLAND = 'FYRQO-ISLAND'
const ISLAND_ATTRS = ['data-c', 'data-e', 'data-p', 'data-s']

const isElement = (n: Node): n is Element => n.nodeType === 1

/** Whether `a` can be updated into `b` (instead of being replaced). */
function compatible(a: Node, b: Node): boolean {
  if (a.nodeType !== b.nodeType) return false
  if (!isElement(a)) return true
  const e = b as Element
  if (a.tagName !== e.tagName || a.id !== e.id) return false
  if (a.tagName === ISLAND)
    return ISLAND_ATTRS.every((k) => a.getAttribute(k) === e.getAttribute(k))
  if (a.hasAttribute('data-persist'))
    return a.getAttribute('data-persist') === e.getAttribute('data-persist')
  return true
}

/** Imports a node from the fetched document; scripts in it are recreated so they run. */
function adopt(node: Node): Node {
  const copy = document.importNode(node, true)
  if (isElement(copy)) {
    const scripts = copy.tagName === 'SCRIPT' ? [copy] : [...copy.querySelectorAll('script')]
    for (const old of scripts) {
      const fresh = document.createElement('script')
      for (const attr of old.attributes) fresh.setAttribute(attr.name, attr.value)
      fresh.textContent = old.textContent
      if (old === copy) return fresh
      old.replaceWith(fresh)
    }
  }
  return copy
}

function syncAttributes(a: Element, b: Element): void {
  for (const { name } of [...a.attributes]) if (!b.hasAttribute(name)) a.removeAttribute(name)
  for (const { name, value } of b.attributes)
    if (a.getAttribute(name) !== value) a.setAttribute(name, value)
}

function update(a: Node, b: Node): Node {
  if (!isElement(a)) {
    if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue
    return a
  }
  // Same island, same inputs: leave the live component alone. Same for `data-persist`.
  if (a.tagName === ISLAND || a.hasAttribute('data-persist')) return a
  const e = b as Element
  syncAttributes(a, e)
  // Form fields: the attribute is the default; keep what the user typed unless the server changed it.
  morphChildren(a, e)
  return a
}

/** Morphs the children of `parent` into those of `next`. */
export function morphChildren(parent: Node, next: Node): void {
  const old = [...parent.childNodes]
  const used = new Set<Node>()
  const byId = new Map<string, Element>()
  for (const n of old) if (isElement(n) && n.id) byId.set(n.id, n)
  let cursor = 0
  let ref: Node | null = parent.firstChild
  for (const b of [...next.childNodes]) {
    let match: Node | undefined
    const id = isElement(b) ? b.id : ''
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
        if (used.has(o) || (isElement(o) && o.id)) continue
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
  syncAttributes(current, next)
  morphChildren(current, next)
}

/**
 * Updates `<head>` to the fetched page's, in its order (equal-precedence CSS depends on it): new
 * tags added, gone ones removed, kept ones untouched unless they must move.
 */
export function mergeHead(next: Document): void {
  const head = document.head
  // Tags the next page has: `null` until one in the page is kept for it.
  const kept = new Map<string, Element | null>()
  for (const el of next.head.children) kept.set(el.outerHTML, null)
  for (const el of [...head.children]) {
    const key = el.outerHTML
    if (kept.get(key) === null) kept.set(key, el)
    else if (!el.hasAttribute('data-fyrqo-keep')) el.remove()
  }
  let prev: Element | null = null
  for (const want of next.head.children) {
    let el = kept.get(want.outerHTML)
    kept.delete(want.outerHTML)
    if (!el) {
      if (want.tagName === 'SCRIPT') {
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
