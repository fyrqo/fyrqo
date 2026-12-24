/**
 * Morphs the live DOM into a newly fetched page, touching only what differs.
 *
 * Unchanged nodes are kept as they are, so their state survives: scroll positions, focus,
 * open `<details>`, CSS animations, and live islands. Islands are compared by their chunk,
 * export and props; an island whose inputs did not change is never re-rendered. Its children are not its own: they
 * stand between marks in its HTML, and are morphed there when the server sent others.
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
 * it is left as it is, like an island. Once the server sends other markup, one in a layout stays and takes what the
 * server changed, which is told from what it sent before, not from what is on screen. One in the page is replaced, and
 * starts from the new markup.
 */

import { parsePage, trustedHTML } from './trusted.ts'

const ISLAND = 'FYRQO-ISLAND'
const ISLAND_ATTRS = ['data-c', 'data-e', 'data-p', 'data-s']

/**
 * An element with the markup the server sent for it, as it came. A custom element that is defined changes its own
 * attributes and children, so the page no longer says what it was sent. (On the element, as the island loader notes it
 * too: the code of an island can define an element before this module runs.) `$$root`: the same of the shadow root that
 * the server wrote for it. For an island the loader says whether it has started.
 */
export type Noted = Element & {
  $$html?: string
  $$root?: string | undefined
  $$live?: { loading?: unknown }
}

const isElement = (n: Node): n is Noted => n.nodeType === 1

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

/** What the class of a custom element says about it (`static formAssociated`). */
const says = (el: Element, name: string): unknown =>
  Reflect.get(customElements.get(el.localName) ?? {}, name)

/** A form-associated custom element: its value lives in the element, sent through `ElementInternals`. */
const custom = (el: Element): boolean => says(el, 'formAssociated') === true

/** A custom element, defined or not: Fyrqo's (`fyrqo-*`) and the page's own. */
const dashed = (el: Element): boolean => el.localName.includes('-')
const own = (el: Element): boolean => dashed(el) && !el.localName.startsWith('fyrqo-')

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
 * What is noted on the nodes of the document (there, as the dev server's client has a copy of this module). `$$page`:
 * the element in which a page brought it. `$$tag`, on `<body>`: its tag as the server sent it last.
 */
export type Marked = Node & { $$page?: (Element & Marked) | null | undefined; $$tag?: Element }
const page = (): Marked => document.body

/**
 * The island or the custom element in which a page brought `n`: what one of them takes out of itself is its own. (The
 * page is no part of an element around its outlet.)
 */
function home(n: Marked): Element | null | undefined {
  let up = n.$$page
  while (up && !dashed(up)) up = up.$$page
  return up?.localName === 'fyrqo-outlet' ? null : up
}

/**
 * Whether another script put `n` into `<head>` or `<body>`: a chat, a consent banner, the styles of a library, or what
 * an island took out of itself. It stays when the page changes. Before `begin` nobody knows, and all of it is the
 * page's.
 */
const foreign = (n: Marked): boolean =>
  (n.parentNode === document.head || n.parentNode === document.body) &&
  !!page().$$tag &&
  (!n.$$page || !!home(n))

/**
 * The page as the browser loaded it: what is in it now came with it. The loader of the islands has noted what was there
 * before one of them started. What came after that at the end of `<head>` or `<body>` is of an island or a script that
 * was faster than the router, or it is how a stream brings its parts.
 * @internal
 */
export function begin(): void {
  if (page().$$tag)
    // (Elements only, as it does: a text or a comment there is the page's.)
    for (const { lastElementChild } of [document.head, document.body])
      for (
        let el: (Element & Marked) | null = lastElementChild;
        el && el.$$page !== el.parentNode;
        el = el.previousElementSibling
      )
        if (el.nodeName !== 'SCRIPT') el.$$page ??= null
  const all: Marked[] = [...document.querySelectorAll('*'), ...nodesOf(document.body)]
  for (const n of all) if (n.$$page === undefined) n.$$page = n.parentElement
  page().$$tag ??= document.importNode(document.body)
  remember()
}

/** Notes what the server sent for a custom element that has not started. */
const note = (el: Noted): void => {
  el.$$html ??= el.outerHTML
  el.$$root ??= el.shadowRoot?.innerHTML
}

/**
 * Notes what the server sent for the elements new to the page, while they still are as it sent them.
 * @internal
 */
export function remember(): void {
  for (const el of document.querySelectorAll(TRACKED)) if (!served.has(el)) served.set(el, said(el))
  // One that is defined by now can have changed itself: what it was sent is not known.
  for (const el of document.querySelectorAll<Noted>(':not(:defined)')) if (own(el)) note(el)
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
function compatible(a: Node | undefined, b: Node): boolean {
  if (a?.nodeType !== b.nodeType || foreign(a)) return false
  if (!isElement(a)) return true
  const e = b as Element
  if (a.tagName !== e.tagName || idOf(a) !== idOf(e)) return false
  // What a `<template>` holds is not among its children.
  if (a.tagName === 'TEMPLATE') return a.innerHTML === e.innerHTML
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
 * `script` again, so that it runs once it is in the page: one from a fetched document does not. The browser parses it
 * from its HTML, which a page with Trusted Types allows for its text and its address alike. Whether it may run is up
 * to the Content Security Policy, as for any script.
 */
const runnable = (script: Element): Element | null =>
  document.createRange().createContextualFragment(trustedHTML(script.outerHTML)).firstElementChild

/**
 * The shadow roots that the server wrote into a fetched page (`<template shadowrootmode>`), by the element each is for:
 * only the parser of a page that loads makes them.
 */
const roots = new WeakMap<Element, HTMLTemplateElement>()

/** Takes the shadow roots out of the markup in `tree`, and gives each with its element to `take`. */
function shadows(
  tree: ParentNode,
  take: (host: Element, root: HTMLTemplateElement) => unknown,
): void {
  for (const t of tree.querySelectorAll<HTMLTemplateElement>('template[shadowrootmode]')) {
    const host = t.parentElement
    t.remove()
    if (host) take(host, t)
  }
}

/** Makes the shadow root of `host` from what the server wrote. */
function attach(host: Noted, t: HTMLTemplateElement): void {
  host.$$root = t.innerHTML
  try {
    const root = host.attachShadow({
      mode: attr(t, 'shadowrootmode') === 'open' ? 'open' : 'closed',
      delegatesFocus: t.hasAttribute('shadowrootdelegatesfocus'),
    })
    root.append(document.importNode(t.content, true))
    shadows(root, attach)
  } catch {
    // It has made one of its own by now.
  }
}

/**
 * Makes a fetched page ready to be put in, or leaves it to the browser: `false`. A streamed one is whole here: each
 * region goes in place of its fallback. The scripts that its own policy authorizes, and no others, get the nonce of the
 * page that is open. Without one there, a script that the page itself has a nonce for may need it. And under
 * `'strict-dynamic'` the browser runs any script that is put in, also one without a nonce that it refuses when it loads
 * the page.
 */
export function ready(next: Document, headers: Headers): boolean {
  for (const t of next.querySelectorAll<HTMLTemplateElement>('template[data-fq]')) {
    next.getElementById(`fq${t.dataset.fq}`)?.replaceWith(t.content)
    t.nextElementSibling?.remove() // its `<fyrqo-swap>`
    t.remove()
  }
  shadows(next, (host, root) => roots.set(host, root))
  const nonce = document.querySelector<HTMLScriptElement>('script[nonce]')?.nonce
  // (Several policies come as one text, with a comma between them.)
  const rules = (headers.get('content-security-policy') ?? '').split(/[;,]\s*/)
  // The page is not to run as one of the app: only the browser can keep it apart.
  if (rules.some((rule) => /^sandbox\b/i.test(rule))) return false
  const allowed = ['script-src-elem', 'script-src', 'default-src']
    .map((k) => rules.find((rule) => rule.split(/\s/)[0] === k))
    .find(Boolean)
  for (const script of next.querySelectorAll('script')) {
    const own = script.nonce || script.getAttribute('nonce')
    const named = own && allowed?.includes(`'nonce-${own}'`)
    if (named && nonce) script.setAttribute('nonce', nonce)
    else if (
      (allowed?.includes("'strict-dynamic'") || (named && script.closest('fyrqo-outlet'))) &&
      !script.type.includes('json')
    )
      return false
  }
  return true
}

/**
 * Imports a node from the fetched document. What the server sent for the custom elements in it is noted on their copies
 * before they run. Scripts in it are made again so they run, but an inline module the document has run stays the
 * imported copy, which does not run.
 */
function adopt(node: Node): Node {
  const copy = document.importNode(node, true)
  let whole: Marked = copy
  if (isElement(node) && isElement(copy)) {
    const sent = [node, ...node.querySelectorAll('*')]
    // (The copy is the same tree. All of it is read before a script in it is made again.)
    const all: (Noted & Marked)[] = [copy, ...copy.querySelectorAll('*')]
    for (const [i, el] of all.entries()) {
      el.$$page = el.parentElement
      const from = sent[i]
      if (from && own(el)) el.$$html = from.outerHTML
      const root = from && roots.get(from)
      if (root) attach(el, root)
      const fresh = el.localName === 'script' && !ranBefore(el) && runnable(el)
      if (fresh) {
        if (el === copy) whole = fresh
        else el.replaceWith(fresh)
      }
    }
  }
  whole.$$page = document.body
  return whole
}

/** Writes the attributes in which `b` differs from `was` into `a`, apart from the one named `skip`. */
function syncAttributes(a: Element, b: Element, skip = '', was = a): void {
  for (const { name } of [...was.attributes])
    if (name !== skip && !b.hasAttribute(name)) a.removeAttribute(name)
  for (const { name, value } of b.attributes)
    if (name !== skip && was.getAttribute(name) !== value)
      a.setAttribute(name, name === 'srcdoc' ? trustedHTML(value) : value)
}

/**
 * Snapshot scrollers in one read phase. Never force a fresh layout after each custom element replacement. They are put
 * back more than once, as new elements are drawn later. One that is no longer where that left it was moved since, to a
 * place in the page, a field or where the app wants it: it stays there.
 * @internal
 */
export function scrolls(parent: Element): () => void {
  const kept = new Map<Element, [left: number, top: number, x?: number, y?: number]>()
  for (const el of parent.querySelectorAll('*')) {
    if (!own(el)) continue
    for (
      let box = el.parentElement;
      box && box !== document.scrollingElement && !kept.has(box);
      box = box.parentElement
    )
      kept.set(box, [box.scrollLeft, box.scrollTop])
  }
  return () => {
    for (const [box, [left, top, x, y]] of kept) {
      if (!left && !top) continue
      if (x !== undefined && (x !== box.scrollLeft || y !== box.scrollTop)) kept.delete(box)
      else {
        box.scrollTo({ left, top, behavior: 'instant' })
        kept.set(box, [left, top, box.scrollLeft, box.scrollTop])
      }
    }
  }
}

function replace(a: Node, b: Node): Node {
  const fresh = adopt(b)
  a.parentNode?.replaceChild(fresh, a)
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

/** Where an island in a fetched page shows its children: the nodes of each place, with the marks around them. */
function places(el: Node, found: Node[][] = []): Node[][] {
  let place: Node[] | null = null
  for (const n of el.childNodes) {
    place?.push(n)
    if (n.nodeType !== 8) place || places(n, found)
    else if (n.nodeValue === '}') place = null
    else if (n.nodeValue === '{') {
      place = [n]
      found.push(place)
    }
  }
  return found
}

const nodesOf = (el: Node): Node[] => [...el.childNodes]
const names = (el: Node): string =>
  nodesOf(el)
    .map((n) => n.nodeName)
    .join()

/**
 * Whether the nodes in `a` are the ones the server sent (`was`), in the order they came. The element or a script can
 * have added or taken some, or have put them into another order: then one of them shows what another one was sent.
 */
function untouched(a: Node, was: Node): boolean {
  const shown = nodesOf(a).map((n) => n.textContent)
  return (
    names(a) === names(was) &&
    !nodesOf(was).some(({ textContent: t }, i) => t && t !== shown[i] && shown.includes(t))
  )
}

/**
 * Whether what a custom element holds in `a` still is what the server sent (`was`), on the way to everything that it
 * sends otherwise now (`b`). Elements in there that change by themselves have rules of their own.
 */
function intact(a?: Node, b?: Node, was?: Node): boolean {
  if (!a || !b || !was || was.isEqualNode(b)) return true
  return (
    untouched(a, was) &&
    pairs(nodesOf(was), nodesOf(b)).every((at, i) => {
      const n = a.childNodes[at]
      return (
        (n && isElement(n) && (dashed(n) || n.hasAttribute('data-persist'))) ||
        intact(n, b.childNodes[i], was.childNodes[at])
      )
    })
  )
}

/** Whether it is the page that is open, answered again. */
let again: boolean | undefined

/**
 * Whether the custom element `a` can stay and take what the server changed: it is in a layout or its page is still open
 * (a field gets its error), it hears about its own attributes, it is not another field, and it left the rest as it came.
 */
function follows(a: Element, b: Element, was: Element): boolean {
  const heard = String(says(a, 'observedAttributes')).split(',')
  return (
    (again || b.ownerDocument.querySelector('fyrqo-outlet')?.contains(b) === false) &&
    // (A field with another name or value is another one, and keeps what was typed where the morph cannot reach it.)
    !(custom(a) && field(was) !== field(b)) &&
    [...was.attributes, ...b.attributes].every(
      ({ name }) => was.getAttribute(name) === b.getAttribute(name) || heard.includes(name),
    ) &&
    intact(a, b, was)
  )
}

/** Makes `a` what the server sends now (`b`), where that is not what it sent before (`old`: what is on screen). */
function update(a: Node, b: Node, old: Node = a): Node {
  if (!isElement(a) || !isElement(b) || !isElement(old)) {
    if (old.nodeValue === b.nodeValue) return a
    // A custom element hears of another node in its slot (`slotchange`), not of another text in the same one.
    if (a.parentElement && own(a.parentElement)) return replace(a, b)
    a.nodeValue = b.nodeValue
    return a
  }
  if (a.hasAttribute('data-persist')) return a
  // A shadow root is not among the children. Another one from the server is another element.
  const root = roots.get(b)
  if (root?.innerHTML !== (a.$$root ?? (root && a.shadowRoot?.innerHTML))) return replace(a, b)
  if (a.tagName === ISLAND) {
    // One that has not started shows the language it came in.
    if (!a.$$live?.loading && a.getAttribute('data-l') !== b.getAttribute('data-l'))
      return replace(a, b)
    // The same inputs: the live component is left alone. An empty tag of its children is written before all of them
    // have arrived: they are looked at each time.
    const tag = b.getAttribute('data-k')
    if (tag === null || (tag && tag === a.getAttribute('data-k'))) return a
    const live = Reflect.get(a, '$$kids')?.()
    const [next, more] = places(b)
    // One that has not started has no state yet. One that shows them twice has them in two copies.
    if (!live || more) return replace(a, b)
    // The choice in a `<select>` of the island is one of these options: another list has the server's.
    const list = live[0].parentElement?.closest('select')
    const options = list && field(list)
    // (The mark before them stays, so others come after it, also when all of them go.)
    merge(live, next)
    if (list && options !== field(list)) clear(list)
    a.setAttribute('data-k', tag)
    return a
  }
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
      // (Another page is no answer to it: the router notes when it gets none.)
      if (same) skip = 'data-nav-error'
      else changed.add(a)
    }
    // `open` is the visitor's while the server sends what it sent before, and the server's once it changes.
    else if (same) skip = 'open'
  }
  // Form fields: the attributes (and a textarea's text) are the default. What the visitor typed or chose stays
  // unless the server changed the default, or the form: the value on screen would be sent for another record.
  const reset = (another && !elsewhere) || field(old) !== field(b)
  if (elsewhere) tied.push([a, b, owner(a)])
  // The page in a layout is compared with what is on screen, and so is a custom element that is not defined yet.
  let was = dashed(a) ? a : old
  if (own(a)) {
    const now = b.outerHTML
    if (customElements.get(a.localName)) {
      const had = a.$$html
      if ((had ?? a.outerHTML) === now) return a
      const from = had && parsePage(had).body.firstElementChild
      if (!from || !follows(a, b, from)) return replace(a, b)
      was = from
    }
    a.$$html = now
  }
  syncAttributes(a, b, skip, was)
  // (Where the element made something else of it, the server sends what it sent before.)
  if (was === a || untouched(a, was)) merge(nodesOf(a), nodesOf(b), a, nodesOf(was))
  another = outer
  if (reset) clear(a)
  return a
}

/** For each of `nodes`, the index of the one in `old` that becomes it, or -1 for a new one. */
function pairs(old: Node[], nodes: Node[]): number[] {
  const byId = new Map(old.map((n, i) => [idOf(n), i]))
  const used = new Set<number>()
  let cursor = 0
  return nodes.map((b) => {
    const id = idOf(b)
    let at = -1
    if (isElement(b) && b.tagName === 'SCRIPT')
      // By what it is, wherever it was: a script that only moved (another one was put before it) must not
      // run a second time, and one that is new or changed is added, so it runs.
      // (Its text and `src` say what it is; its nonce is new with every page.)
      at = old.findIndex(
        (o, i) =>
          !used.has(i) &&
          isElement(o) &&
          o.tagName === 'SCRIPT' &&
          o.textContent === b.textContent &&
          o.getAttribute('src') === b.getAttribute('src'),
      )
    else if (id) {
      const i = byId.get(id) ?? -1
      if (!used.has(i) && compatible(old[i], b)) at = i
    }
    // The next unused old node that fits, looking ahead a few nodes.
    else
      for (let i = cursor; i < cursor + 8; i++)
        if (!used.has(i) && compatible(old[i], b)) {
          at = i
          cursor = i + 1
          break
        }
    used.add(at)
    return at
  })
}

/**
 * Puts `n` before `ref`. One that only changes its place keeps its state where the browser can move it: a frame goes on,
 * and so do a video, an animation and the focus.
 */
const put = (parent: Node, n: Node, ref: Node | null): void =>
  Reflect.apply(
    (n.parentNode === parent && Reflect.get(parent, 'moveBefore')) || parent.insertBefore,
    parent,
    [n, ref],
  )

/** Takes `n` out, unless it has the mark of what stays (announcers, overlays). */
function take(n: Node): void {
  if (!(isElement(n) && n.hasAttribute('data-fyrqo-keep'))) n.parentNode?.removeChild(n)
}

/**
 * Morphs `old`, neighbours in `parent`, into `nodes`. `was`: what the server sent for each of `old`, where that is not
 * what is on screen.
 */
function merge(
  old: Node[],
  nodes: Node[] = [],
  parent: Node | null | undefined = old[0]?.parentNode,
  was = old,
): void {
  const found = pairs(was, nodes)
  const used = new Set(found)
  const gone = new Set(old.filter((_, i) => !used.has(i)))
  // What goes makes room first: a node that is moved for it instead starts again (a frame, a video, the focus).
  // Nodes that scripts added stay beside the page's.
  for (const n of gone) if (!foreign(n)) take(n)
  let ref = old.find((n) => n.parentNode === parent) ?? null
  for (const [i, b] of nodes.entries()) {
    const at = found[i] ?? -1
    const match = old[at]
    let node: Node
    if (match) {
      while (ref && gone.has(ref)) ref = ref.nextSibling
      if (parent && match !== ref) put(parent, match, ref)
      node = update(match, b, was[at])
    } else {
      node = adopt(b)
      parent?.insertBefore(node, ref)
    }
    ref = node.nextSibling
  }
}

/**
 * Morphs `current` (an element in the page) into `next` (from a fetched document). `same`: it is the page that is open,
 * answered again.
 */
export function morph(
  current: Element,
  next: Element,
  restore = scrolls(current),
  same?: boolean,
): void {
  changed = new WeakSet()
  tied = []
  again = same
  // What other scripts set on `<body>` stays too: the server's word is compared with what it said before.
  const was = current === document.body ? page().$$tag : undefined
  syncAttributes(current, next, was && 'class', was)
  if (was) {
    page().$$tag = document.importNode(next)
    if (was.className !== next.className) {
      current.classList.remove(...was.classList)
      current.classList.add(...next.classList)
    }
  }
  merge(nodesOf(current), nodesOf(next), current)
  // What an island or a custom element took out of itself goes with it.
  for (const el of [...document.head.children, ...current.children])
    if (home(el)?.isConnected === false) take(el)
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
    else if (!foreign(el)) take(el)
  }
  let prev: Element | null = null
  for (const want of next.head.children) {
    const key = identity(want)
    let el: (Element & Marked) | null | undefined = kept.get(key)
    kept.delete(key)
    el ||=
      (want.tagName === 'SCRIPT' && !ranBefore(want) && runnable(want)) ||
      document.importNode(want, true)
    // Only what is out of place moves (rarely: two pages sharing styles in a different order).
    // What other scripts put between them stays where it is.
    let ref: Element | null = prev ? prev.nextElementSibling : head.firstElementChild
    while (ref && foreign(ref)) ref = ref.nextElementSibling
    if (el !== ref) put(head, el, ref)
    el.$$page = head
    prev = el
  }
  if (document.title !== next.title) document.title = next.title
}
