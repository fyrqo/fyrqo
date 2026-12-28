import { DISPATCH_KEY } from '#config/keys'
import { booleanText, cssProperty } from '#config/text'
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
import { changes, parts } from '#core/flow'
import { trustedHTML } from './trusted.ts'

type Value = unknown

const reactive = (value: Value): value is (() => Value) | ReadonlySignal<Value> =>
  typeof value === 'function' || isSignal(value)

/** Reads a binding value: calls functions and unwraps signals, tracking both. */
function read(value: Value): Value {
  while (reactive(value)) value = typeof value === 'function' ? value() : value.value
  return value
}

/** Whether a value holds nodes: the children of an island (`staticSlot`). Only the server knows their text. */
const served = (v: Value): boolean => v instanceof Node || (Array.isArray(v) && v.some(served))

/** Raw text elements cannot contain hydration markers. Read the entire child list as a single binding. */
export function text(value: Value): Value {
  const v = read(value)
  if (Array.isArray(v)) {
    const all = v.map(text)
    return served(all) ? all : all.join('')
  }
  return served(v) ? v : v == null || typeof v === 'boolean' ? '' : String(v)
}

function bindValue(value: Value, set: (next: Value) => void): void {
  const run = (): void => {
    const v = read(value)
    // What the server wrote with the children of an island stays.
    if (!served(v)) set(v)
  }
  if (reactive(value)) effect(run)
  else run()
}

/*
 * Hydration. Inside an island the server wraps every dynamic child in `<!--[-->…<!--]-->`. While an island hydrates,
 * `left` is set: templates then take the server's nodes instead of making new ones, and each `insert` hands out the
 * nodes of its region in order (like Solid's and Svelte's claiming). A template takes its nodes when it is inserted,
 * not when the JSX runs, because JSX is a value that may be created before (or without) its place: until then it is a
 * function, run in the owner the JSX was created in. A part that does not fit is drawn, as after a change of its state,
 * and takes the place of the server's.
 */

/** The server nodes that are left for the region being filled, the last one first. */
let left: Node[] | null = null
/** The container being mounted. */
let root: Element | null = null
/** Why the server HTML could not be used as it is. */
let failed: unknown

const mismatch = (): unknown => (failed = new Error('hydration mismatch'))

/** An element that may hold what a visitor puts in. */
export interface Field extends Element {
  type?: string
  value?: string
  defaultValue?: string
  checked?: boolean
  defaultChecked?: boolean
  selected?: boolean
  defaultSelected?: boolean
  options?: ArrayLike<Field>
  multiple?: boolean
  form?: Element | null
  focus?: HTMLElement['focus']
}

/**
 * What the state takes each field of the started islands to hold. `undefined`: nobody has looked yet. `null`: the
 * visitor was faster than the island, so the field knows better.
 */
const known = new Map<Field, unknown>()
let watch: ((island: Element) => void) | undefined

/** The values of the options that are chosen. */
const chosen = (el: Field): string[] =>
  Array.from(el.options ?? []).flatMap((o) => (o.selected ? `${o.value}` : []))

/** What a field holds: the options that are chosen (if it has any yet), whether it is checked, or its text. */
const held = (el: Field): unknown =>
  el.options ? el.options[0] && String(chosen(el)) : el.checked || el.value

/** The state has written a field, so it knows what is in there. */
function note(el: Field): void {
  if (known.get(el) !== undefined) known.set(el, held(el))
}

/**
 * Tells the state what its fields hold by now: the visitor was faster than the island, or the browser put a text back
 * without an event (Chrome after Back, once the page is parsed). Runs before a click or submit that could use it.
 */
function check(e?: Event): void {
  const from = e?.target as Field
  // An event on a field speaks for that field alone: the others may have waiting events of their own.
  if (known.has(from)) {
    if (e?.type !== 'click') known.set(from, held(from))
    return
  }
  const loaded = document.readyState === 'complete'
  for (const [el, was] of known)
    if (was === undefined) loaded || known.set(el, held(el))
    else if (held(el) !== was && (el.type !== 'radio' || el.checked))
      for (const type of ['input', 'change']) el.dispatchEvent(new Event(type, { bubbles: true }))
  // From now on only a visitor changes a field.
  if (loaded) known.clear()
}

/**
 * Keeps what was put into the fields of an island before it started. Called by every module with a form field or a
 * handler of its events, so that other islands load nothing of it.
 */
export function fields(): void {
  watch = (island) => {
    const host = island.closest('fyrqo-island')
    const inner = island.querySelector('fyrqo-island')
    for (const el of island.querySelectorAll<Field>('input:not([type=button]),textarea,select')) {
      // Those of an island among the children are not this island's.
      if (inner && el.closest('fyrqo-island') !== host) continue
      const changed = el.options
        ? Array.from(el.options).some((o) => o.selected !== o.defaultSelected)
        : el.checked !== el.defaultChecked ||
          (el.type !== 'checkbox' && el.value !== el.defaultValue)
      known.set(
        el,
        // What a control makes of its attributes only the browser knows: the first option, the middle of a range.
        changed && held(el) !== held(parse(el.outerHTML).content.firstElementChild ?? el)
          ? null
          : undefined,
      )
    }
    for (const type of ['input', 'change', 'click', 'submit', 'pageshow'])
      addEventListener(type, check, true)
    // After the island's `onMount` and all events that waited for it: those tell what changed while its code loaded.
    setTimeout(check)
  }
}

const isMark = (n: Node | null | undefined, data: string): boolean =>
  n?.nodeType === 8 && n.nodeValue === data

/** Steps from a region's `<!--[-->` to its `<!--]-->`; other nodes are returned as they are. */
function skip(n: Node | null): Node | null {
  if (isMark(n, '[')) while (n && !isMark(n, ']')) n = n.nextSibling
  return n
}

/**
 * A template's node: its name, its text, the shapes in it, and itself. Read once, since each row is compared with it.
 * For `compare`: the names of its attributes.
 */
type Shape = [name: string, text: string | null, kids: Shape[], node: Part, attributes?: string[]]
type Part = Node & Partial<Pick<Element, 'getAttribute' | 'getAttributeNames' | 'replaceWith'>>
const shape = (node: Node): Shape => [
  node.nodeName,
  node.nodeValue,
  Array.from(node.childNodes, shape),
  node,
]

/** Whether server node `s` has the static structure of a template (regions skipped). `each` gets every pair. */
function same(t: Shape, s?: Node | null, each?: (t: Shape, s: Part) => void): boolean {
  const [name, text, kids] = t
  // Chrome's page translation puts a `<font>` in the place of each text.
  if (!s || (name !== s.nodeName && !(text && s.nodeName === 'FONT'))) return false
  each?.(t, s)
  let next = s.firstChild
  for (const kid of kids) {
    // Only a `<!>`, which has no text, stands for a region.
    const at = kid[1] === '' ? skip(next) : next
    next = at?.nextSibling ?? null
    if (!same(kid, at, each)) return false
  }
  // Without children in the template there is one region, or what `innerHTML` or a script put there.
  return !next || (!kids[0] && (!isMark(s.lastChild, ']') || skip(next) === s.lastChild))
}

/**
 * The node at a template child-index `path` below `node`. In server HTML a dynamic child's region
 * counts as one node, its `<!--]-->`, which stands where the template has its `<!>`.
 */
export function n(node: Node, ...path: number[]): Node {
  for (let i of path) {
    let c = skip(node.firstChild)
    while (c && i--) c = skip(c.nextSibling)
    node = c ?? node
  }
  return node
}

/** HTML in an element that belongs to no page. */
function parse(html: string): HTMLTemplateElement {
  const t = document.createElement('template')
  t.innerHTML = trustedHTML(html)
  return t
}

/** The templates by their HTML, parsed on first use. A part of an `svg` comes with that around it, after a space. */
const shapes: Record<string, Shape> = {}
const parsed = (html: string): Shape =>
  (shapes[html] ??= shape(
    (html[0] === ' ' ? parse(html).content.lastChild : parse(html).content)?.firstChild as Node,
  ))

/** The HTML of the templates that `compare` has not seen. */
const made: string[] = []
/** Whether the server node `el` is one of the template `html`, read as `t`. `compare` looks at more than its tags. */
let fits: (t: Shape, el: Node, html: string) => boolean = (t, el) => same(t, el)

type Template = (bind?: (el: Node) => void) => Node | (() => Node)

/**
 * Creates a template from static HTML. Calling it returns a copy, after running `bind` on it; while an island
 * hydrates, a function that takes the server's node where the value is inserted, if that is one of the template.
 */
export function template(html: string): Template {
  made.push(html)
  let copied: Node | undefined
  return (bind) => {
    const make = (): Node => {
      const own = left
      const t = parsed(html)
      let el = own?.pop()
      if (!el || !fits(t, el, html)) {
        if (own) mismatch()
        left = null
        // Only hydration needs the `<!>` of a last child.
        copied ??= parsed(html.replace(/<!><\//g, '</'))[3]
        // Import into the active document so defined custom elements upgrade before property bindings run.
        el = document.importNode(copied, true)
      }
      bind?.(el)
      left = own
      return el
    }
    if (!left) return make()
    const owner = getOwner()
    let el: Node | undefined
    return () => {
      el ??= runWithOwner(owner, () => untrack(make))
      return el
    }
  }
}

/** The templates of the page with the same tags, by those tags and by the HTML of each. */
const alike: Record<string, [html: string, most: number][]> = {}

/**
 * Compares the texts and attributes of server nodes with those of the templates, too. Called by every module with
 * parts that can stand where another one with the same tags does, such as the branches of a condition. If the nodes
 * have more of the other one, they get those of the template that takes them. What a script, an extension or the
 * visitor changed on them stays otherwise.
 */
export function compare(): void {
  /** The templates with the tags of the one in question. */
  let all: (typeof alike)[string]
  /** Whether to read attributes, and whether Chrome's page translation put a `<font>` in the place of a text. */
  let attributes: boolean
  let translated: boolean
  /**
   * How many of the texts and attributes of a template are on `el`, less those that are not there. Below any number if
   * the tags are others. `write`: puts them there. If it is false, only a text that was translated.
   */
  const count = (t: Shape, el?: Node | null, write?: boolean): number => {
    let points = 0
    const fit = same(t, el, (part, s) => {
      const [, text, kids, node] = part
      if (text) {
        const now = s.nodeValue
        // A translated text does not tell whose it is.
        if (!now) translated = true
        points += now === text ? 1 : now ? -1 : 0
        if (write || (write === false && !now)) s.replaceWith?.(node.cloneNode())
      } else {
        // A space after the template says that its elements without children show nothing.
        if (!kids[0] && s.firstChild && t[3].nextSibling) {
          points--
          if (write) s.textContent = ''
        }
        if (attributes && s instanceof Element) {
          part[4] ??= node.getAttributeNames?.() ?? []
          for (const name of write ? [...s.getAttributeNames(), ...part[4]] : part[4]) {
            const now = s.getAttribute(name)
            const next = node.getAttribute?.(name)
            // A space stands for a value that the browser sets.
            points += now === next ? 1 : next === ' ' ? (now === null ? 0 : 1) : now ? 0 : -1
            // One that no template has is what a custom element gave itself.
            if (write && (!s.localName.includes('-') || all.join().includes(` ${name}`)))
              put(s, name, next)
          }
        }
      }
    })
    return fit ? points : -Infinity
  }
  fits = (t, el, html) => {
    for (const html of made) {
      const tags = `${html.match(/<\/?\w+/g)}`
      if (alike[html]) continue
      alike[html] = alike[tags] ??= []
      // How many texts and attributes it has. Its HTML tells without being parsed.
      alike[html].push([html, html.split(/="[^"]*"| [^ "=<>]+(?=[ >])|>[^<]+/).length - 1])
    }
    made.length = 0
    all = alike[html] ?? []
    translated = false
    // Mostly no other one has these tags. Then the texts are enough, unless something speaks against it.
    attributes = all.length > 1
    let own = count(t, el)
    if (own < 0) {
      attributes = true
      own = count(t, el)
    }
    const other =
      own < 0 ||
      (attributes &&
        // Mostly another one has not enough of them to win.
        all.some(([html, most]) => most > own && count(parsed(html), el) > own))
    return (!other && !translated) || count(t, el, other) > -Infinity
  }
}

/** Calls a component without tracking, so its setup runs once. */
export function c<P>(component: (props: P) => Value, props: P): Value {
  return untrack(() => component(props))
}

/** The nodes from the mark `n` before the children of an island through the one after them. */
const marked = (n: Node | null | undefined, all: Node[] = []): Node[] | undefined => {
  for (; n; n = n.nextSibling) {
    all.push(n)
    if (isMark(n, '}')) return all
  }
}

/**
 * The children of the island being mounted, which the server rendered between `<!--{-->` and `<!--}-->`. Its code
 * never draws them: they are a function that gives those nodes, taken where they stand and read again each time,
 * since a stream and a navigation can change them. `tag`: a list if the server's HTML has no such marks.
 */
export function staticSlot(tag: string | string[]): () => Node[] {
  const own = root as Element & ParentNode
  // Without marks they are not shown, or are the text of an attribute or a `<textarea>`: that stays.
  let nodes: Node[] = [document.createDocumentFragment()]
  const marks = document.createTreeWalker(own, 128)
  let start: Node | null | undefined = marks.nextNode()
  while (start && !isMark(start, '{')) start = marks.nextNode()
  // Firefox's page translation took the marks away. Without them the children would be lost: the HTML stays.
  if (!start && tag[1]) throw mismatch()
  const before = start?.previousSibling
  const take = (): Node[] => {
    const at = left?.at(-1)
    // An island can show them more than once: each place has its own.
    if (isMark(at, '{')) start = at
    nodes = marked(start) ?? nodes
    for (const n of nodes) if (left?.at(-1) === n) left.pop()
    return nodes
  }
  // Now too: an island that starts without them takes them off the page, and can show them later. A navigation asks
  // for them when it finds none there.
  take()
  Reflect.set(own, '$$kids', take)
  onCleanup(() => {
    // Back to where the server had them, should the island not be drawn after all: behind the mark of their region,
    // or first in the container. If it has ended, that keeps them: put back into the page, it starts again.
    if (before) before.after(...take())
    else own.prepend(...take())
    queueMicrotask(() => own.firstChild || own.append(...nodes))
  })
  return take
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
  // The text here before: the server's, or that of the last run.
  let t = (left ? text && left.at(-1) : prev.at(~out.length)) as Text | undefined
  // Chrome's page translation puts a `<font>` in the place of each text: a new one goes there.
  if (t?.nodeType === 3 || t?.nodeName === 'FONT') left?.pop()
  // The parser made one text of adjacent ones: the first takes it.
  if (t?.nodeType !== 3 || out.includes(t)) t = document.createTextNode(text)
  else if (t.data !== text) t.data = text
  out.push(t)
}

/** Not every browser can move a node without taking it out. */
type Parent = Node & Partial<Pick<ParentNode, 'moveBefore'>>
type Place = (parent: Parent, nodes: Node[], at: Node | null, end: Node | null) => void

/** Puts `nodes` into `parent`, in this order. `at`: the first of them that is there, or `end`, what comes after them. */
let place: Place = (parent, nodes, at) => {
  for (const n of nodes)
    if (n === at) at = n.nextSibling
    else parent.insertBefore(n, at)
}

/**
 * Moves the fewest nodes when a list changes its order. One that moves keeps its state where the browser can move it:
 * a frame, a video, an animation. The focus stays in every browser. Called by every module with a `<For>`.
 */
export function rows(): void {
  place = (parent, nodes, at, end) => {
    /** Those that stay: the most of them that stand in the wanted order. */
    let stay: Set<Node> | undefined
    for (const n of nodes) {
      const here = n.parentNode === parent
      if (here && n !== at && !stay) {
        const now = new Map<Node, number>()
        for (let n = at; n && n !== end; n = n.nextSibling) now.set(n, now.size)
        // The last one of the best run of each length: that with the lowest place, and the one before it.
        type Run = [node: Node, place: number, before: Run | undefined]
        const runs: Run[] = []
        let long = 0
        for (const n of nodes) {
          const i = now.get(n)
          if (i === undefined) continue
          // From where the last one went: most rows stand behind it, also when a block of them has moved.
          while ((runs[long]?.[1] ?? i) < i) long++
          while ((runs[long - 1]?.[1] ?? 0) > i) long--
          runs[long] = [n, i, runs[long - 1]]
        }
        stay = new Set()
        for (let run = runs.at(-1); run; run = run[2]) stay.add(run[0])
      }
      if (n === at || stay?.has(n)) at = n.nextSibling
      else if (here && parent.moveBefore) parent.moveBefore(n, at)
      else {
        const focused: Field | null = document.activeElement
        parent.insertBefore(n, at)
        // A row that is there and put in again, as in Safari, loses the focus.
        if (n.contains(focused)) focused?.focus?.({ preventScroll: true })
      }
    }
  }
}

/**
 * Inserts `value` into `parent` before `marker`, updating it when its signals change. Without a marker it comes last.
 * `all`: in the place of what is there.
 */
export function insert(
  parent: Parent,
  value: Value,
  marker?: Node | null,
  all: unknown = left,
): void {
  // A last child has no marker, but a region in the server HTML.
  const end = marker ?? (left && isMark(parent.lastChild, ']') ? parent.lastChild : null)
  /** The nodes in this place, the last one first. */
  let current: Node[] = []
  if (all)
    for (
      let n = end ? end.previousSibling : parent.lastChild;
      n && !(end && isMark(n, '['));
      n = n.previousSibling
    )
      current.push(n)
  let own = left && [...current]
  /** What follows an empty place. */
  let after: Node | null = null
  const here = (n?: Node | null): n is Node => n?.parentNode === parent
  const draw = (value: Value): void => {
    const outer = left
    left = own
    try {
      const next: Node[] = []
      toNodes(value, next, current)
      // Firefox takes every comment out when it translates a page.
      if (end && !here(end))
        parent.insertBefore(end, current.find(here)?.nextSibling ?? (here(after) ? after : null))
      // Mostly the server's nodes are the wanted ones, and stay.
      if (own?.length !== 0 || next.some((n, i) => n !== current.at(~i))) {
        const keep = new Set(next)
        const old: Node[] = []
        let ref: Node | null = end
        for (const n of current) {
          const at = here(n) ? n : ref ? ref.previousSibling : parent.lastChild
          if (at === n || at?.nodeName === 'FONT') {
            old.push(at)
            ref = at
          }
        }
        // The first one first: browsers take much longer from the end. One that leaves may take another along.
        for (const n of old.reverse()) {
          if (keep.has(n)) continue
          // The children of the island stay together, also those that came between their marks since.
          if (isMark(n, '{')) document.createDocumentFragment().append(...(marked(n) ?? []))
          else if (here(n)) parent.removeChild(n)
        }
        // In this order the first option of a `<select>` is the chosen one, and elements start as in a page.
        place(parent, next, old.find(here) ?? end, end)
        current = next.reverse()
      }
      if (!current[0]) for (after = end; after?.nodeType === 8; ) after = after.nextSibling
      if (own?.length) mismatch()
    } finally {
      left = outer
      own = null
    }
  }
  /** What changes in there is drawn again by itself, and makes nothing around it anew. */
  const show = (value: Value): void => {
    const all = parts(value)
    if (changes(all)) effect(() => draw(all))
    else draw(all)
  }
  if (reactive(value))
    effect(() => {
      const outer = left
      left = own
      let now: Value
      try {
        now = typeof value === 'function' ? value() : value.value
      } finally {
        left = outer
      }
      show(now)
    })
  else show(value)
}

const classValue = (v: Value): Value =>
  v && typeof v === 'object'
    ? (Array.isArray(v) ? v.filter(Boolean) : Object.keys(v).filter((k) => Reflect.get(v, k))).join(
        ' ',
      )
    : v

/** Writes an attribute if it differs (hydration sets every binding once). `null` and `false`: removes it. */
function put(el: Element, name: string, v: Value): void {
  const text = v === true ? '' : String(v)
  if (v == null || v === false) el.removeAttribute(name)
  else if (el.getAttribute(name) !== text) el.setAttribute(name, text)
}

/** Binds an attribute. Functions and signals update it reactively. */
export function attr(el: Element, name: string, value: Value): void {
  bindValue(value, (v) => {
    if (name === 'class') v = classValue(v)
    // ARIA states are the words "true" and "false": `aria-pressed={false}` is a toggle that is off, not no toggle.
    else if (typeof v === 'boolean' && booleanText(name)) v = String(v)
    // An object (or array) for a custom element is one of its properties, whose names have no dash:
    // `<pm-chart data={rows} page-sizes={[10, 20]}>`. Strings, numbers and booleans stay attributes.
    if (v && typeof v === 'object' && el.localName.includes('-'))
      Reflect.set(
        el,
        name.replace(/-(.)/g, (_, c: string) => c.toUpperCase()),
        v,
      )
    else put(el, name, v)
  })
}

/** Binds a DOM property such as `value` or `checked`. `field`: the one it belongs to, for an `<option>`. */
export function prop(el: Element, name: string, value: Value, field: Field = el): void {
  // What was put into a field before the island started stays: `check` tells the state.
  let keep = known.get(field) === null
  bindValue(value, (v) => {
    v ??= ''
    if (!keep && Reflect.get(el, name) !== v) {
      Reflect.set(el, name, v)
      note(field)
    }
    keep = false
  })
}

/** Binds the value of a `<select>`: which of its options are chosen. */
export function select(el: Field, value: Value): void {
  let values: Set<string>
  let keep = known.get(el) === null
  /** What it held after the last look. */
  let was: unknown
  const apply = () => {
    for (const option of el.querySelectorAll('option')) {
      const selected = values.has(option.value)
      if (option.selected !== selected) option.selected = selected
      if (selected && !el.multiple) break
    }
    was = held(el)
    note(el)
  }
  bindValue(value, (v) => {
    values = new Set([v ?? ''].flat().map(String))
    if (!keep) apply()
    keep = false
  })
  // Choices can arrive later than the binding, for example in a list filled by a resource. By then the visitor may have
  // chosen something else.
  if (getOwner()) {
    const look = () => {
      if (held(el) !== was) values = new Set(chosen(el))
      was = held(el)
    }
    // Once the event is over: the app may take the choice back, and a reset of the form chooses the first option.
    const later = () => setTimeout(look)
    // Before the handlers of the app: they may give the select another value, or other options.
    el.addEventListener(
      'change',
      () => {
        look()
        later()
        if (el.form) on(el.form, 'reset', later)
      },
      true,
    )
    const observer = new MutationObserver(apply)
    observer.observe(el, { childList: true, subtree: true, attributeFilter: ['value'] })
    onCleanup(() => {
      observer.disconnect()
      // The form may stay, as when a row of it goes.
      el.form?.removeEventListener('reset', later)
    })
  }
}

/** Binds `innerHTML`. */
export function html(el: Element, value: Value): void {
  bindValue(value, (v) => {
    v ??= ''
    const now = el.innerHTML
    if (now === v) return
    if (left) {
      // Of the `<path/>` in an icon the browser makes `<path></path>`.
      if (now.replace(/><\/\w+>/g, '/>') === v) return
      // The server's HTML stays with what others made of it, if it has the same text and the same drawings, whose text is
      // only a title. If it has neither: the same HTML. An element like it, which belongs to no page, tells: what is in
      // an `svg` is not read as HTML.
      const own = parse('').content.ownerDocument.importNode(el)
      own.innerHTML = trustedHTML(String(v))
      const shown = (e: Element) =>
        e.textContent + Array.from(e.querySelectorAll('svg,svg>*'), (x) => x.outerHTML).join() ||
        e.innerHTML
      if (shown(el) === shown(own)) return
    }
    Reflect.set(el, 'innerHTML', v)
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
        const css = text.replace(/\s*!important\s*$/i, '')
        const priority = css === text ? '' : 'important'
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
 * Hydrates `container`: adopts the server-rendered DOM inside it as the output of `fn()`, binding events and effects to
 * the existing nodes. Draws what does not match, and dispatches `fyrqo:mismatch` on `container` then. Returns a
 * disposer.
 */
export function hydrate(fn: () => Value, container: Element): () => void {
  let end: (() => void) | undefined
  watch?.(container)
  try {
    end = mount(fn, container, true)
  } catch (error) {
    // Code can need an element of its JSX at once, which only a drawn island has.
    failed = error
  }
  if (failed)
    container.dispatchEvent(new CustomEvent('fyrqo:mismatch', { bubbles: true, detail: failed }))
  return end ?? render(fn, container)
}

function mount(fn: () => Value, container: Element, claim: boolean): () => void {
  return createRoot((dispose) => {
    const outer = left
    const host = root
    root = container
    // Any list makes JSX wait for its place.
    left = claim ? [] : null
    failed = null
    try {
      // The server HTML stays until the view is there, so the page stays usable if that fails.
      insert(container, fn(), null, true)
    } catch (e) {
      dispose()
      throw e
    } finally {
      left = outer
      root = host
    }
    return () => {
      dispose()
      container.textContent = ''
    }
  })
}
