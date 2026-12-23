import { ISLAND_PROPS_WARN_BYTES, RENDER_TIMEOUT } from '#config/defaults'
import { etag } from '#config/download'
import { STATE_KEY } from '#config/keys'
import { logError } from '#config/log'
import { booleanText, cssProperty, escapeHtml, unescapeHtml } from '#config/text'
/**
 * Helpers imported by ssr-mode compiled code. Rendering is synchronous string building, so
 * the per-render context can live in a module variable for the duration of one render call.
 */
import {
  getOwner,
  isSignal,
  isThenable,
  runInScope,
  runWithOwner,
  type Scope,
  SSR_HOOKS,
  setScopeLookup,
  settled,
  untrack,
} from '#core'
import { CAUGHT } from '#core/flow'
import { type Owner, setScopeCarrier } from '#core/reactive'
import { dataOf, isAnswer } from '#router/answers'
import { asyncContext } from './async-context.ts'
import { childrenTag } from './children-tag.ts'
import { promisesOf } from './promises.ts'

export { mergeProps } from '#core'

/** Already-escaped HTML. */
export class SSRNode {
  readonly t: string
  constructor(html: string) {
    this.t = html
  }
  toString(): string {
    return this.t
  }
}

export { escapeHtml }

function read(v: unknown): unknown {
  while (typeof v === 'function' || isSignal(v)) {
    v = typeof v === 'function' ? (v as () => unknown)() : (v as { value: unknown }).value
  }
  return v
}

/** Joins compiled template parts with already-rendered values. */
export function ssr(strings: readonly string[], ...values: string[]): SSRNode {
  let out = strings[0] as string
  for (let i = 0; i < values.length; i++) out += (values[i] as string) + (strings[i + 1] as string)
  return new SSRNode(out)
}

/**
 * The children of an island, as its code gets them, each with what goes around it: `<!--{-->` before the first and
 * `<!--}-->` after the last. The browser has no copy of them and finds them by these marks.
 */
const around = new WeakMap<object, readonly [string, string]>()

/**
 * Renders any child value to escaped HTML. Without `marks` in an element that holds only text (`textarea`, `title`),
 * where the marks around an island's children would show.
 */
export function esc(value: unknown, marks = true): string {
  const v = read(value)
  if (v == null || typeof v === 'boolean') return ''
  if (marks && islandDepth > 0 && typeof v === 'object') {
    const mark = around.get(v)
    if (mark) return mark[0] + esc(v, false) + mark[1]
  }
  if (isThenable(v)) {
    // An async component's result, or a promise placed in JSX: like <Await> without a fallback.
    const s = settled(suspend(v))
    if (s.status === 'fulfilled') return esc(s.value, marks)
    if (s.status === 'rejected') throw s.error
    return ''
  }
  if (v instanceof SSRNode) return v.t
  if (Array.isArray(v)) {
    let out = ''
    for (const item of v) out += esc(item, marks)
    return out
  }
  return escapeHtml(String(v))
}

/**
 * Renders a dynamic child of an element. Inside an island it goes between `<!--[-->` and
 * `<!--]-->`, so the browser can tell it from its static siblings and adopt it when hydrating.
 */
export function hole(value: unknown): string {
  const html = esc(value)
  return islandDepth > 0 ? `<!--[-->${html}<!--]-->` : html
}

/** Renders a value as raw HTML (for `innerHTML`). */
export function raw(value: unknown): string {
  const v = read(value)
  return v == null ? '' : String(v)
}

/** An array or an object with fields of its own, not a date, an address or a file. */
const isData = (v: object): boolean =>
  Array.isArray(v) || [Object.prototype, null].includes(Object.getPrototypeOf(v))

/** Renders one attribute, including its leading space, or nothing. `own`: it belongs to a custom element. */
export function ssrAttr(name: string, value: unknown, own = false): string {
  let v = read(value)
  if (v && typeof v === 'object' && around.has(v)) v = v.valueOf()
  if (name === 'className') name = 'class'
  if (name === 'class' && v && typeof v === 'object') {
    v = Array.isArray(v)
      ? v.filter(Boolean).join(' ')
      : Object.keys(v)
          .filter((k) => (v as Record<string, unknown>)[k])
          .join(' ')
  } else if (name === 'style' && v && typeof v === 'object') {
    const style = v as Record<string, unknown>
    v = Object.keys(style)
      .filter((k) => style[k] != null && style[k] !== false)
      .map((k) => `${cssProperty(k)}:${style[k]}`)
      .join(';')
  }
  // ARIA states are the words "true" and "false": `aria-pressed={false}` is a toggle that is off, not no toggle.
  if (typeof v === 'boolean' && booleanText(name)) v = String(v)
  if (v == null || v === false) return ''
  if (v === true) return ` ${name}`
  if (typeof v === 'object') {
    // Data for a custom element. In an island the browser sets the property. Elsewhere only the HTML reaches the
    // element, which reads the property from JSON, as those built with Lit do.
    if (!own || islandDepth > 0 || !isData(v)) return ''
    // JSON has no text for a `bigint`, for an object that holds itself, or for one whose own `toJSON` gives none.
    let json: string | undefined
    try {
      json = JSON.stringify(v)
    } catch {}
    if (json === undefined) return ''
    v = json
  }
  return ` ${name}="${escapeHtml(String(v))}"`
}

/**
 * Keys a spread never writes as attributes: events in any case (`onClick` is a handler, and `onclick: "…"` from data
 * would be script, so it is dropped as React does), and names HTML has no attribute for (space, quotes, `<>/=`,
 * controls), which would break out of the tag.
 */
const NOT_ATTRIBUTE = /^on.|[\s"'<>/=\p{Cc}]|^$/iu

/** Renders a props object as attributes, skipping events, refs, children and names that aren't attributes. */
export function ssrSpread(props: Record<string, unknown> | null | undefined, tag?: string): string {
  let out = ''
  if (!props) return out
  for (const key of Object.keys(props)) {
    if (
      /^(?:children|innerHTML|textContent|innerText|ref)$/.test(key) ||
      key.startsWith('client:') ||
      NOT_ATTRIBUTE.test(key)
    )
      continue
    if (key === 'value' && (tag === 'select' || tag === 'textarea')) continue
    if (key === 'selected' && tag === 'option' && selection) continue
    out += ssrAttr(key === 'htmlFor' ? 'for' : key, props[key], tag?.includes('-'))
  }
  return out
}

// Like islandDepth, this is scoped to one synchronous render. The callback covers nested optgroups.
let selection: Set<string> | undefined

/** What an option without a `value` stands for: its text as a browser reads it, white space collapsed. */
const optionText = (html: string): string =>
  unescapeHtml(html.split(/<[^>]*>/).join(''))
    .split(/[\t\n\f\r ]+/)
    .filter(Boolean)
    .join(' ')

/** Renders an intrinsic element with merged props or special HTML content rules. */
export function ssrTag(
  tag: string,
  props: Record<string, unknown> | null | undefined,
  children?: (() => string) | false,
): string {
  const attrs = props ?? {}
  let start = '<' + tag + ssrSpread(attrs, tag)
  if (children === false) return start + '>'
  const value = tag === 'textarea' || tag === 'select' ? read(attrs.value) : undefined
  const previous = selection
  if (tag === 'select')
    selection =
      value == null ? undefined : new Set((Array.isArray(value) ? value : [value]).map(String))
  let text = ''
  try {
    if (tag === 'textarea' && value != null) text = escapeHtml(String(value))
    else if (children) text = children()
    else if (Object.hasOwn(attrs, 'innerHTML')) text = raw(attrs.innerHTML)
    else if (Object.hasOwn(attrs, 'textContent')) text = esc(attrs.textContent, false)
    else if (Object.hasOwn(attrs, 'innerText')) text = esc(Reflect.get(attrs, 'innerText'), false)
    else if (Object.hasOwn(attrs, 'children'))
      text =
        tag === 'textarea' || tag === 'title' ? esc(attrs.children, false) : hole(attrs.children)
    if (tag === 'option' && selection?.has(String(read(attrs.value) ?? optionText(text))))
      start += ' selected'
    if (tag === 'style') text = text.replaceAll('</', '<\\/')
    if (tag === 'script' && /^application\/(?:ld\+)?json$/i.test(String(attrs.type)))
      text = text.replaceAll('<', '\\u003c')
    if (tag === 'textarea' && text.startsWith('\n')) text = '\n' + text
    return start + '>' + text + '</' + tag + '>'
  } finally {
    selection = previous
  }
}

/** Calls a component without tracking. An answer it returns (`return notFound()`) is thrown, never rendered. */
export function c<P>(component: (props: P) => unknown, props: P): unknown {
  const r = state
  if (!r) return dataOf(untrack(() => component(props)))
  // Each call gets a key from its place in the tree, the same in every render pass, so an
  // async component is called once: later passes reuse its promise.
  const key = `${path}.${counter++}`
  const saved = [path, counter] as const
  path = key
  counter = 0
  try {
    const cached = r.calls.get(key)
    if (cached) return cached
    const result = dataOf(untrack(() => component(props)))
    if (isThenable(result)) {
      r.calls.set(key, result)
      // Listened to at once: a component beside it may throw before this one's place in the page is reached.
      settled(result)
    }
    return result
  } finally {
    ;[path, counter] = saved
  }
}

export type IslandStrategy = 'load' | 'idle' | 'visible' | 'interaction'

export interface IslandUse {
  id: string
  url: string
  strategy: IslandStrategy
  /** Its catalog chunk for the page's locale (`fyrqo/i18n`). */
  catalog?: string
}

export interface RenderContext {
  /** Maps island module ids to client chunk URLs. */
  resolveIsland: (id: string) => string | undefined
  /** Islands rendered so far, in order. */
  islands: IslandUse[]
  /** The browser hydrates all of it as one, as if it were the inside of an island (`fyrqo/vite`). */
  root?: boolean
  dev: boolean
  /** Bytes of an island's props past which `dev` warns (`app.islands.propsWarn`). `0`: never. Default 16 384. */
  propsWarn?: number
  /** Per-request scope; stores keep their server instances here. Created if omitted. */
  scope?: Scope
  /** An island's catalog chunk for the page's locale (`fyrqo/i18n`), if it has text in it. */
  resolveCatalog?: (id: string) => string | undefined
}

/** Key under which stores register snapshot functions in a render scope. */

/** Collects `{ storeId: snapshot }` for stores used during a render. */
export function collectState(scope: Scope): Record<string, unknown> | null {
  const entries = scope.data.get(STATE_KEY) as Map<string, () => unknown> | undefined
  if (!entries || entries.size === 0) return null
  const out: Record<string, unknown> = {}
  for (const [id, snapshot] of entries) out[id] = snapshot()
  return out
}

let context: RenderContext | null = null
let islandDepth = 0

/** Runs `fn` as if at island depth `depth`, where `image` hands out the automatic image priority. */
function within<T>(depth: number, image: typeof SSR_HOOKS.image, fn: () => T): T {
  const saved = [islandDepth, SSR_HOOKS.image] as const
  islandDepth = depth
  SSR_HOOKS.image = image
  try {
    return fn()
  } finally {
    ;[islandDepth, SSR_HOOKS.image] = saved
  }
}

/**
 * Carries the render context across `await` inside async components, so islands they render
 * still become interactive. Without AsyncLocalStorage, islands after an `await` stay static HTML.
 */
const storage = asyncContext<RenderContext | undefined>()
/** The request a call belongs to, across its `await`s: hooks, loaders, actions and endpoints share its stores. */
const requests = asyncContext<Scope | undefined>()
if (storage && requests) {
  // After an `await`, a render's own scope first, then its request's.
  setScopeLookup(() => storage.getStore()?.scope ?? requests.getStore())
  setScopeCarrier((scope, fn) => {
    // What runs for another request, or for none (an `app` store), is no part of the render that caused it.
    const render = context
    context = null
    try {
      return storage.run(undefined, () => requests.run(scope ?? undefined, fn))
    } finally {
      context = render
    }
  })
}
// Its request's hooks and loaders run outside the render, before and after it.
SSR_HOOKS.rendering = () => context !== null || storage?.getStore() !== undefined

/**
 * Runs a request's `fn` with `scope` as its scope, through every `await` where the runtime has AsyncLocalStorage;
 * elsewhere until its first `await` only.
 */
export function runInRequest<T>(scope: Scope, fn: () => T): T {
  return requests ? requests.run(scope, fn) : runInScope(scope, fn)
}

/** Async renders in progress, to explain islands that lost their context. */
let rendering = 0
let warned = false

/* ------------------------------------------------------------------ async rendering */

/** A region (a Suspense boundary, or the whole page) and the promises it waits for. */
interface Region {
  pending: Set<PromiseLike<unknown>>
}

/** A part of the page that streams: a region, or what an `<ErrorBoundary>` shows in its place. */
interface Part extends Position {
  render: () => unknown
  pending: Set<PromiseLike<unknown>>
}

/** A Suspense region sent as its fallback, to be rendered again and streamed when ready. */
interface Deferred extends Part {
  id: number
}

interface RenderState {
  /** Stream Suspense regions (true), or wait for everything (false). */
  stream: boolean
  deferred: Deferred[]
  ids: number
  /** Async component results by tree position. */
  calls: Map<string, unknown>
}

let state: RenderState | null = null
let region: Region | null = null
let path = ''
let counter = 0

/**
 * Returns the promise for this place in the tree: a promise created while rendering is new in
 * every render pass, so the first pass's promise stands for it. Waits for it while pending.
 */
function suspend<T>(value: T): T {
  if (!isThenable(value)) return value
  let p = value as PromiseLike<unknown>
  const key = `${path}.${counter}`
  if (state) {
    counter++
    const first = state.calls.get(key) as PromiseLike<unknown> | undefined
    if (first) {
      // Made again by this pass and used by nobody: its failure is the first one's, and must not end the process.
      if (first !== p && value instanceof Promise) settled(value)
      p = first
    } else state.calls.set(key, p)
  }
  let outcome = settled(p)
  // An answer in place of the value (`return error(404)`) fails it, as a thrown one does: from the next pass on.
  if (outcome.status === 'fulfilled' && isAnswer(outcome.value)) {
    p = Promise.reject(outcome.value)
    state?.calls.set(key, p)
    outcome = settled(p)
  }
  if (outcome.status === 'pending') region?.pending.add(p)
  else if (outcome.status === 'rejected') promisesOf(context?.scope)?.told(outcome.error)
  return p as T
}

function boundary(render: () => unknown, fallback: () => unknown): SSRNode {
  const r = state as RenderState
  const outer = region
  const own: Region = { pending: new Set() }
  const start = { path, counter, depth: islandDepth, owner: getOwner() }
  region = own
  // Images in a region never take the automatic priority: it may stream after the shell.
  const image = SSR_HOOKS.image
  SSR_HOOKS.image = undefined
  let html: string
  try {
    html = esc(render())
  } finally {
    region = outer
    SSR_HOOKS.image = image
  }
  if (own.pending.size === 0) return new SSRNode(html)
  if (!r.stream) {
    // Not streaming: the page waits for this region's data like any other.
    for (const p of own.pending) outer?.pending.add(p)
    return new SSRNode(html)
  }
  const id = ++r.ids
  r.deferred.push({ id, render, ...start, pending: own.pending })
  return new SSRNode(`<fyrqo-suspense id="fq${id}">${esc(fallback())}</fyrqo-suspense>`)
}

/** Where a render pass starts: its place in the tree, its island depth, and what is around it there. */
interface Position {
  path: string
  counter: number
  depth: number
  /** Contexts and `<ErrorBoundary>`s. */
  owner: Owner | null
}

/** What the nearest `<ErrorBoundary>` around a part that failed shows in its place; nothing without one. */
function caught({ path, counter, depth, owner }: Part, error: unknown): Part | undefined {
  for (let o = owner; o; o = o.owner) {
    const show = o.context?.get(CAUGHT)
    if (typeof show !== 'function') continue
    // It is outside of its boundary: an error of its own goes on to the next one. And its place in the tree is not the
    // part's: what that one called there is not what it calls.
    const at = { path: `${path}!`, counter, depth, owner: o.owner }
    return { ...at, render: () => show(error), pending: new Set() }
  }
  return undefined
}

/**
 * One synchronous render pass with `ctx` active; returns the HTML and what it waited for. `at`:
 * where a streamed region starts (the document itself when omitted).
 */
function pass(
  ctx: RenderContext,
  r: RenderState | null,
  fn: () => unknown,
  at?: Position,
): { html: string; pending: Set<PromiseLike<unknown>> } {
  const saved = { context, state, region, path, counter, islandDepth, hooks: { ...SSR_HOOKS } }
  const own: Region = { pending: new Set() }
  context = ctx
  state = r
  region = own
  path = at?.path ?? ''
  counter = at?.counter ?? 0
  islandDepth = at?.depth ?? (ctx.root ? 1 : 0)
  SSR_HOOKS.suspend = suspend
  SSR_HOOKS.boundary = r ? boundary : undefined
  // Each pass of the document starts the automatic image priority afresh.
  SSR_HOOKS.image = at ? undefined : { auto: true }
  // A render collects the state its stores hand to the browser.
  ctx.scope ??= { data: new Map<unknown, unknown>([[STATE_KEY, new Map()]]) }
  try {
    const scope = ctx.scope
    const show = (): string => esc(untrack(fn))
    const run = (): string => runInScope(scope, at ? () => runWithOwner(at.owner, show) : show)
    const html = storage ? storage.run(ctx, run) : run()
    return { html, pending: own.pending }
  } finally {
    ;({ context, state, region, path, counter, islandDepth } = saved)
    SSR_HOOKS.suspend = saved.hooks.suspend
    SSR_HOOKS.boundary = saved.hooks.boundary
    SSR_HOOKS.image = saved.hooks.image
  }
}

/** Renders `fn()` to an HTML string with `ctx` active. Pending promises render as nothing. */
export function renderToString(fn: () => unknown, ctx: RenderContext): string {
  return pass(ctx, null, fn).html
}

/** Thrown when data a page waits for takes longer than the render timeout. */
export class RenderTimeoutError extends Error {}

const settle = (pending: Set<PromiseLike<unknown>>, deadline: number): Promise<void> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new RenderTimeoutError('The page took too long to load')),
      Math.max(0, deadline - Date.now()),
    )
    Promise.allSettled(pending).then(() => {
      clearTimeout(timer)
      resolve()
    })
  })

/** Renders again and again until nothing is pending. */
async function complete(
  ctx: RenderContext,
  r: RenderState,
  fn: () => unknown,
  deadline: number,
  at?: Position,
): Promise<string> {
  rendering++
  try {
    return await completeLoop(ctx, r, fn, deadline, at)
  } finally {
    rendering--
  }
}

async function completeLoop(
  ctx: RenderContext,
  r: RenderState,
  fn: () => unknown,
  deadline: number,
  at?: Position,
): Promise<string> {
  for (;;) {
    const mark = r.deferred.length
    const ids = r.ids
    const { html, pending } = pass(ctx, r, fn, at)
    if (pending.size === 0) return html
    // Regions found in a pass we're about to redo would be found again.
    r.deferred.length = mark
    r.ids = ids
    await settle(pending, deadline)
  }
}

export interface RenderOptions {
  /** Milliseconds to wait for data before giving up. Default 10 000. */
  timeout?: number
  /** Report a delayed region without discarding the already delivered shell. */
  onError?: (cause: unknown, id: number) => void
}

/** Renders everything, waiting for all data: complete HTML (for prerendering and crawlers). */
export function renderToStringAsync(
  fn: () => unknown,
  ctx: RenderContext,
  options: RenderOptions = {},
): Promise<string> {
  const r: RenderState = { stream: false, deferred: [], ids: 0, calls: new Map() }
  return complete(ctx, r, fn, Date.now() + (options.timeout ?? RENDER_TIMEOUT))
}

export interface RenderStream {
  /** The page with each pending Suspense region showing its fallback. */
  shell: string
  /** True if regions follow in `chunks`. */
  streaming: boolean
  /** Each finished region as HTML that replaces its fallback, in the order they finish. */
  chunks: AsyncGenerator<string>
}

/**
 * Puts each streamed region in place of its fallback (inlined once per streamed page). A region ends with
 * `<fyrqo-swap>`, not a script of its own, so the page's inline scripts are the same on every request and a
 * Content Security Policy can list their hashes. What the browser noted as sent for the elements around it (`$$html`, see
 * `dom/loader-router.ts`) has the region too then: with the fallback, the client router would take them for changed.
 */
export const SWAP_SCRIPT =
  '<script>customElements.get("fyrqo-swap")||customElements.define("fyrqo-swap",class extends HTMLElement{connectedCallback(){const t=this.previousElementSibling;if(t?.dataset.fq){const f=document.getElementById("fq"+t.dataset.fq);for(let e=f;e=e?.parentElement;)e.$$html&&=e.$$html.replace(f.outerHTML,()=>t.innerHTML);f?.replaceWith(t.content);t.remove()}this.remove()}})</script>'

/**
 * Renders the page shell (waiting only for data outside any Suspense region), then streams
 * each region as its data arrives. One that fails or misses the timeout shows what the nearest `<ErrorBoundary>`
 * around it shows, and keeps its fallback without one.
 */
export async function renderToStream(
  fn: () => unknown,
  ctx: RenderContext,
  options: RenderOptions = {},
): Promise<RenderStream> {
  const deadline = Date.now() + (options.timeout ?? RENDER_TIMEOUT)
  const r: RenderState = { stream: true, deferred: [], ids: 0, calls: new Map() }
  const shell = await complete(ctx, r, fn, deadline)
  /** The HTML of a part, or of what an `<ErrorBoundary>` around it shows when it fails or takes too long. */
  const finished = async (part: Part): Promise<string> => {
    try {
      await settle(part.pending, deadline)
      return await complete(ctx, r, part.render, deadline, part)
    } catch (e) {
      const instead = caught(part, e)
      if (!instead) throw e
      return finished(instead)
    }
  }
  async function* chunks(): AsyncGenerator<string> {
    const running = new Map<number, Promise<{ id: number; html: string | null }>>()
    const start = (d: Deferred): void => {
      const task = finished(d).then(
        (html) => ({ id: d.id, html }),
        (e) => {
          if (options.onError) options.onError(e, d.id)
          else logError(null, `streamed region ${d.id} failed`, e)
          return { id: d.id, html: null }
        },
      )
      running.set(d.id, task)
    }
    let next = 0
    const startNew = (): void => {
      while (next < r.deferred.length) start(r.deferred[next++] as Deferred)
    }
    startNew()
    while (running.size > 0) {
      const done = await Promise.race(running.values())
      running.delete(done.id)
      // A finished region may contain regions of its own: they stream too.
      startNew()
      if (done.html !== null)
        yield `<template data-fq="${done.id}">${done.html}</template><fyrqo-swap></fyrqo-swap>`
    }
  }
  return { shell, streaming: r.deferred.length > 0, chunks: chunks() }
}

/** What JSON.stringify changes in a prop without a word (dev only): the first such value inside, with its path. */
function changedIn(v: unknown, path: string, seen: Set<object>): string | undefined {
  if (typeof v === 'function')
    return `${path} is a function, which JSON leaves out, so it is undefined on the client. Pass data (an id) and import the function in the island.`
  if (v instanceof Map || v instanceof Set)
    return `${path} is a ${v.constructor.name}: it arrives as {} on the client. Pass an array or a plain object.`
  if (v instanceof Date)
    return `${path} is a Date: it arrives as a string on the client. Pass \`date.toISOString()\`, and make a Date of it in the island where one is needed.`
  if (v === null || typeof v !== 'object' || seen.has(v) || seen.size > 2000) return undefined
  seen.add(v)
  if (typeof (v as { toJSON?: unknown }).toJSON === 'function') return undefined
  for (const [k, x] of Object.entries(v)) {
    const found = changedIn(x, Array.isArray(v) ? `${path}[${k}]` : `${path}.${k}`, seen)
    if (found) return found
  }
  return undefined
}

/**
 * The dev warning for an island whose props are large: they are JSON in the HTML of every page that renders it.
 * The Rust runtime warns with the same words.
 */
export function largeProps(
  name: string,
  json: string,
  limit: number = ISLAND_PROPS_WARN_BYTES,
): string | undefined {
  // `0` turns the warning off. UTF-8 takes at most 3 bytes per UTF-16 unit: most props are ruled out unencoded.
  if (limit === 0 || json.length * 3 <= limit) return undefined
  const bytes = new TextEncoder().encode(json).length
  if (bytes <= limit) return undefined
  return `[fyrqo] island <${name}>: its props are ${Math.round(bytes / 1024)} KB of JSON in the HTML of every page that renders it (the warning starts at ${Math.round(limit / 1024)} KB, \`app.islands.propsWarn\`). Pass the island only what it shows, or let it fetch the rest from an endpoint.`
}

/** Children that show nothing: an island gets them as they are, so it can ask whether it has any. */
const nothing = (v: unknown): boolean =>
  (!v && typeof v !== 'bigint') || v === true || (Array.isArray(v) && !v.length)

/** A child of an island, rendered. A string or a number becomes an object that acts like it. */
function mark(child: unknown, first = true, last = true): object {
  const node: object = /^(?:string|number|bigint)$/.test(typeof child)
    ? Object(child)
    : new SSRNode(esc(child))
  around.set(node, [first ? '<!--{-->' : '', last ? '<!--}-->' : ''])
  return node
}

/** The children of an island for its code: several stay a list. */
function markAll(v: unknown): unknown {
  if (nothing(v)) return v
  return Array.isArray(v) ? v.map((x, i) => mark(x, i === 0, i === v.length - 1)) : mark(v)
}

/**
 * Reads the children of an island for its code. They render as outside of the island: one among them starts by itself.
 * A function stays one that marks what each call returns.
 */
function readChildren(children: () => unknown, image: typeof SSR_HOOKS.image): unknown {
  return within(0, image, () => {
    const v = children()
    if (typeof v !== 'function') return markAll(isSignal(v) ? v.value : v)
    // `{expr}` compiles to a function without parameters: its value now answers whether there are children.
    const known = v.length ? [] : [read(v)]
    if (known.length && nothing(known[0])) return known[0]
    return new Proxy(v, {
      apply: (fn, self, args) =>
        within(0, image, () => markAll(known.length ? known.pop() : Reflect.apply(fn, self, args))),
    })
  })
}

function serializeProps(
  props: Record<string, unknown>,
  children: unknown,
  dev: boolean,
  name: string,
  propsWarn?: number,
): string {
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(props)) {
    if (key.startsWith('client:') || (key === 'url' && props['client:only'])) continue
    if (key === 'children') {
      if (!props['client:only']) out.children = children
      continue
    }
    let v = props[key]
    if (isSignal(v)) v = v.value
    if (typeof v === 'function') {
      if (dev)
        console.warn(
          `[fyrqo] island <${name}> prop "${key}" is not serializable and is dropped on the client`,
        )
      continue
    }
    const changed = dev ? changedIn(v, key, new Set()) : undefined
    if (changed) console.warn(`[fyrqo] island <${name}>: ${changed}`)
    out[key] = v
  }
  try {
    const json = JSON.stringify(out)
    const large = dev ? largeProps(name, json, propsWarn) : undefined
    if (large) console.warn(large)
    return json
  } catch (e) {
    throw new Error(
      `[fyrqo] island <${name}>: its props must be JSON values to reach the browser (${e instanceof Error ? e.message : String(e)}). Pass strings, numbers, booleans, null, arrays and plain objects; convert BigInt, Map, Set and class instances, and break circular references.`,
    )
  }
}

/** The parts of a table or a select: the HTML parser lets no island stand around one. */
const PART =
  /^(?:\s|<!--[[\]{}]-->)*<(t(?:r|d|h|head|body|foot)|col(?:group)?|caption|opt(?:ion|group))(?=[\s>])/

/**
 * Wraps a component the compiler marked as needing client JS. On the server it renders the
 * component's HTML inside `<fyrqo-island>` with everything the loader needs to bring it to life.
 */
export function island<P extends object>(
  id: string,
  name: string,
  component: (props: P) => unknown,
): (props: P) => unknown {
  return (props: P) => {
    const ctx = context ?? storage?.getStore() ?? null
    if (!ctx && rendering > 0 && !warned) {
      warned = true
      console.warn(
        `[fyrqo] island <${name}> rendered after an \`await\` in an async component without AsyncLocalStorage: it stays static HTML. Render it outside the async component, or pass it the data through <Await>.`,
      )
    }
    const url = ctx?.resolveIsland(id)
    if (!ctx || !url || islandDepth > 0) {
      if (ctx && !url && ctx.dev) console.warn(`[fyrqo] no client chunk for island ${id}#${name}`)
      return component(props)
    }
    const record = props as Record<string, unknown>
    let strategy: IslandStrategy = 'visible'
    for (const key of Object.keys(record)) {
      if (key.startsWith('client:') && record[key]) strategy = key.slice(7) as IslandStrategy
    }
    // A client-only page: the server sends its fallback, the browser renders it right away.
    const only = record['client:only']
    if (only) strategy = 'load'
    let html: string
    let children: unknown
    let tag: string | undefined
    // A client-only page's fallback is replaced, not hydrated: it renders as outside the island.
    if (only) html = typeof only === 'function' ? esc(only()) : ''
    else {
      const { image } = SSR_HOOKS
      let kids: unknown = 'not read'
      const own = Object.hasOwn(props, 'children')
        ? new Proxy(props, {
            get(given, key) {
              if (key !== 'children') return Reflect.get(given, key)
              kids = readChildren(() => record.children, image)
              return kids
            },
          })
        : props
      // The browser renders the island again without the document's state: no automatic priority.
      html = within(1, undefined, () => esc(component(own)))
      // The children are HTML already: the browser finds them by their marks (`staticSlot`). A list: do not expect any.
      if (nothing(kids)) children = kids
      else {
        tag = childrenTag(html)
        children = tag === undefined ? [etag(html)] : '{}'
      }
    }
    const part = ctx.dev ? PART.exec(html)?.[1] : undefined
    if (part)
      console.warn(
        `[fyrqo] island <${name}> draws <${part}>, and the browser takes it out of its place: an island has an element around it, which may not stand there. Make the whole ${part.startsWith('opt') ? 'select' : 'table'} the island.`,
      )
    const catalog = ctx.resolveCatalog?.(id)
    ctx.islands.push(catalog ? { id, url, strategy, catalog } : { id, url, strategy })
    const data = escapeHtml(serializeProps(record, children, ctx.dev, name, ctx.propsWarn))
    const l = catalog ? ` data-l="${escapeHtml(catalog)}"` : ''
    const s = `${strategy === 'visible' ? '' : ` data-s="${strategy}"`}${only ? ' data-u' : ''}${tag === undefined ? '' : ` data-k="${tag}"`}`
    return new SSRNode(
      `<fyrqo-island data-c="${escapeHtml(url)}" data-e="${escapeHtml(name)}" data-p="${data}"${l}${s}>${html}</fyrqo-island>`,
    )
  }
}
