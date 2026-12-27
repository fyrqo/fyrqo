import { RENDER_TIMEOUT } from '#config/defaults'
import { etag } from '#config/download'
import { STATE_KEY } from '#config/keys'
import { logError } from '#config/log'
import { type Maybe, thenOver, whenHere } from '#config/maybe'
import { booleanText, escapeHtml } from '#config/text'
/**
 * Helpers imported by ssr-mode compiled code. Rendering is synchronous string building, so
 * the per-render context can live in a module variable for the duration of one render call.
 */
import {
  Await,
  ErrorBoundary,
  getOwner,
  isSignal,
  isThenable,
  runInScope,
  runWithOwner,
  type Scope,
  SSR_HOOKS,
  Suspense,
  setScopeLookup,
  settled,
  untrack,
} from '#core'
import { CAUGHT } from '#core/flow'
import { type Owner, setScopeCarrier } from '#core/reactive'
import { dataOf, isAnswer } from '#router/answers'
import { asyncContext } from './async-context.ts'
import { classText, NOT_ATTRIBUTE, optionText, styleText } from './attributes.ts'
import { childrenTag } from './children-tag.ts'
import { isData, nothing, serializeProps, warnOfPart } from './island-props.ts'
import { dropPlaces, fillPlaces, isAsync, keepPlace, Late, type LateValue } from './late.ts'
import { promisesOf } from './promises.ts'
import {
  type Deferred,
  type IslandStrategy,
  type Part,
  type Position,
  type Region,
  type RenderContext,
  type RenderOptions,
  type RenderState,
  type RenderStream,
  settle,
} from './render-context.ts'

export { mergeProps } from '#core'
export {
  collectState,
  type IslandStrategy,
  type IslandUse,
  type RenderContext,
  type RenderOptions,
  type RenderStream,
  RenderTimeoutError,
} from './render-context.ts'
export { SWAP_SCRIPT } from './swap-script.ts'

/** Already-escaped HTML. */
export class SSRNode {
  readonly t: string
  constructor(html: string) {
    this.t = html
  }
  /** As a text it can end anywhere (an attribute, JSON), where no place may be filled with HTML later. */
  toString(): string {
    return dropPlaces(filled(this.t))
  }
  toJSON(): { t: string } {
    return { t: this.toString() }
  }
}

export { escapeHtml }

function read(v: unknown): unknown {
  while (typeof v === 'function' || (typeof v === 'object' && isSignal(v))) {
    v = typeof v === 'function' ? (v as () => unknown)() : (v as { value: unknown }).value
  }
  return v
}

/** An element as compiled code wrote it: its text, or (before 0.33) the parts and the rendered values between. */
export function ssr(html: string | readonly string[], ...values: string[]): SSRNode {
  return new SSRNode(typeof html === 'string' ? html : String.raw({ raw: html }, ...values))
}

/**
 * The children of an island, as its code gets them, each with what goes around it: `<!--{-->` before the first and
 * `<!--}-->` after the last. The browser has no copy of them and finds them by these marks.
 */
const marksOf = new WeakMap<object, readonly [string, string]>()

/**
 * Renders any child value to escaped HTML. Without `marks` in an element that holds only text (`textarea`, `title`),
 * where the marks around an island's children would show.
 */
export function esc(value: unknown, marks = true): string {
  const at = counter++
  // The usual case. There is nothing in a text that could need a place in the tree.
  if (typeof value === 'string') return escapeHtml(value)
  if (typeof value === 'number') return String(value)
  // An element that is written already, a row of a list say. In an island it may be a child with marks.
  if (value instanceof SSRNode && islandDepth === 0) return filled(value.t)
  enter()
  const outer = path
  slot = at
  counter = 0
  const html = shown(value, marks)
  path = outer
  slot = -1
  counter = at + 1
  return html
}

function shown(value: unknown, marks: boolean): string {
  const v = read(value)
  if (typeof v === 'string') return escapeHtml(v)
  if (v == null || typeof v === 'boolean') return ''
  if (marks && islandDepth > 0 && typeof v === 'object') {
    const mark = marksOf.get(v)
    if (mark) return mark[0] + esc(v, false) + mark[1]
  }
  if (v instanceof SSRNode) return filled(v.t)
  const waits = isThenable(v)
  if (waits || v instanceof Late) {
    const after = late()
    if (after) {
      // Listened to at once: the pass that waits for it comes later.
      if (waits) settled(v)
      return place(after, v, marks)
    }
    if (!waits) return esc(v.render, marks)
    // An async component's result, or a promise placed in JSX: like <Await> without a fallback.
    const s = settled(suspend(v))
    if (s.status === 'fulfilled') return esc(s.value, marks)
    if (s.status === 'rejected') throw s.error
    return ''
  }
  if (Array.isArray(v)) {
    let out = ''
    for (const item of v) out += esc(item, marks)
    return out
  }
  return escapeHtml(String(v))
}

/** The render that the caller belongs to after an `await` in an async component: no pass is active there. */
const late = (): RenderContext | undefined => (context ? undefined : storage?.getStore())

/** The contexts and `<ErrorBoundary>`s around the code that runs, also after an `await`. */
const around = (): Owner | null => getOwner() ?? (late() && owners?.getStore()) ?? null

/** Keeps the place of a value here. */
const place = (after: RenderContext, value: unknown, marks: boolean): string =>
  keepPlace(after, { value, marks, depth: islandDepth, selection, owner: around() })

/** The render that `html` waits for: something in it came late, and no pass is active. */
function waiting(html: string): RenderContext | undefined {
  const after = late()
  return after?.late && html.includes(after.late.mark) ? after : undefined
}

/** Shows a value that came late, in the pass that is active now. */
function showLate({ value, marks, depth, selection: chosen, owner }: LateValue): string {
  const saved = selection
  selection = chosen
  try {
    const show = (): string =>
      within(depth, depth > 0 ? undefined : SSR_HOOKS.image, () => esc(value, marks))
    return owner ? runWithOwner(owner, show) : show()
  } finally {
    selection = saved
  }
}

/** HTML with what came late in its places. After an `await` they are kept: the pass that shows it fills them. */
const filled = (html: string): string =>
  context?.late ? fillPlaces(html, context.late, showLate) : html

/**
 * Renders a dynamic child of an element. Inside an island it goes between `<!--[-->` and
 * `<!--]-->`, so the browser can tell it from its static siblings and adopt it when hydrating.
 */
export function hole(value: unknown): string {
  const html = esc(value)
  return islandDepth > 0 ? `<!--[-->${html}<!--]-->` : html
}

/** What `at` left for `put`: the path around each value that is read now, and its place in that path. */
const outers: string[] = []
const places: number[] = []
let open = 0

/** Takes the place of a dynamic child, before the code that reads it: what that code draws belongs to this place. */
export function at(): number {
  // Only a pass that can come again needs to know its places.
  if (!state) return -1
  enter()
  outers[open] = path
  places[open] = slot = counter
  counter = 0
  return open++
}

/** `hole` for a value that was read in the place `at` took: no function is made only to be called once. */
export function put(taken: number, value: unknown): string {
  const html =
    typeof value === 'string'
      ? escapeHtml(value)
      : typeof value === 'number'
        ? String(value)
        : shown(value, true)
  if (taken >= 0) {
    path = outers[taken] ?? ''
    slot = -1
    counter = (places[taken] ?? 0) + 1
    open = taken
  }
  return islandDepth > 0 ? `<!--[-->${html}<!--]-->` : html
}

/** Renders a value as raw HTML (for `innerHTML`). */
export function raw(value: unknown): string {
  const v = read(value)
  return v == null ? '' : v instanceof SSRNode ? filled(v.t) : String(v)
}

/** Renders one attribute, including its leading space, or nothing. `own`: it belongs to a custom element. */
export function ssrAttr(name: string, value: unknown, own = false): string {
  let v = read(value)
  if (name === 'className') name = 'class'
  if (typeof v === 'string') return ` ${name}="${escapeHtml(v)}"`
  if (v && typeof v === 'object' && marksOf.has(v)) v = v.valueOf()
  if (name === 'class' && v && typeof v === 'object') v = classText(v)
  else if (name === 'style' && v && typeof v === 'object') v = styleText(v)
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
    // What follows depends on the whole text.
    const after = /^(?:option|textarea|style|script)$/.test(tag) && waiting(text)
    if (after)
      return place(after, new Late(() => new SSRNode(ssrTag(tag, props, () => filled(text)))), true)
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

/** Runs `fn` as what follows an `await` runs: in the render, but in no pass. */
function outside<T>(fn: () => T): T {
  const saved = { context, state, region }
  context = state = region = null
  try {
    return fn()
  } finally {
    ;({ context, state, region } = saved)
  }
}

/** Runs `fn`, whose contexts are those of `owner` also after its `await`s. */
const under = <T>(owner: Owner | null, fn: () => T): T =>
  owners && (owners.getStore() ?? null) !== owner ? owners.run(owner, fn) : fn()

const PARTS = new Set<unknown>([Suspense, Await, ErrorBoundary])

/** Calls a component without tracking. An answer it returns (`return notFound()`) is thrown, never rendered. */
export function c<P>(component: (props: P) => unknown, props: P): unknown {
  const r = state
  if (!r) {
    const own = (): unknown => dataOf(untrack(() => component(props)))
    if (!late()) return own()
    const owner = around()
    // These need a pass to wait in, or to catch what fails in it.
    if (PARTS.has(component)) return new Late(() => runWithOwner(owner, () => c(component, props)))
    const result = under(owner, () => runWithOwner(owner, own))
    // Listened to at once, as below: what called it may still wait for something else, or never show it.
    if (isThenable(result)) settled(result)
    return result
  }
  // Each call gets a key from its place in the tree, the same in every render pass, so an
  // async component is called once: later passes reuse its promise.
  enter()
  const outer = path
  const at = counter
  const key = `${outer}.${at}`
  path = key
  counter = 0
  try {
    const cached = r.calls.get(key)
    if (cached) return cached
    const own = (): unknown => dataOf(untrack(() => component(props)))
    const call = storage && isAsync(component) ? () => outside(own) : own
    const result = under(getOwner(), call)
    if (isThenable(result)) {
      r.calls.set(key, result)
      // Listened to at once: a component beside it may throw before this one's place in the page is reached.
      settled(result)
    }
    return result
  } finally {
    path = outer
    slot = -1
    counter = at + 1
  }
}

let context: RenderContext | null = null
let islandDepth = 0

/** Whether what runs now is rendered for an island. */
export const inIsland = (): boolean => islandDepth > 0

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
/** The contexts around an async component, for what it renders after an `await`. */
const owners = asyncContext<Owner | null>()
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
SSR_HOOKS.around = around

/**
 * Runs a request's `fn` with `scope` as its scope, through every `await` where the runtime has AsyncLocalStorage;
 * elsewhere until its first `await` only. `fn` gets the scope: it needs no function of its own for each request.
 */
export function runInRequest<T, S extends Scope>(scope: S, fn: (scope: S) => T): T {
  return requests ? requests.run(scope, fn, scope) : runInScope(scope, () => fn(scope))
}

/** The scope of the request the caller works for, also in a callback that comes later, where the runtime knows it. */
export const requestScope = (): Scope | undefined => requests?.getStore()

/** Async renders in progress, to explain islands that lost their context. */
let rendering = 0
let warned = false

/* ------------------------------------------------------------------ async rendering */

let state: RenderState | null = null
let region: Region | null = null
/**
 * The place in the tree that renders now, and how many places in it are taken. Each component takes one, and each value,
 * whatever it shows: one that waits shows nothing in this pass and a list in the next, and what comes after it keeps its
 * place.
 */
let path = ''
let counter = 0
/** The value in `path` that renders now, until something in it needs a path. Most show a text, which needs none. */
let slot = -1

/** Goes into the value that renders now: from here on `path` is its own. */
function enter(): void {
  if (slot >= 0 && state) path += `.${slot}`
  slot = -1
}

/**
 * Returns the promise for this place in the tree: a promise created while rendering is new in
 * every render pass, so the first pass's promise stands for it. Waits for it while pending.
 */
function suspend<T>(value: T): T {
  if (!isThenable(value)) return value
  let p = value as PromiseLike<unknown>
  enter()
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
  enter()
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
  // It has a place of its own in the tree: what it waits for there is not what the content waits for.
  const after = { path, counter }
  path = `${start.path}.${start.counter}?`
  counter = 0
  try {
    return new SSRNode(`<fyrqo-suspense id="fq${id}">${esc(fallback())}</fyrqo-suspense>`)
  } finally {
    ;({ path, counter } = after)
  }
}

/**
 * What the children of an `<ErrorBoundary>` show, or what it shows in their place. They render here and not where the
 * boundary stands, which would be too late to catch the error of an async component or of one in a list.
 */
function attempt(children: () => unknown, instead: (error: unknown) => unknown): SSRNode {
  enter()
  const start = { path, counter }
  try {
    return new SSRNode(esc(children))
  } catch (e) {
    // It has a place of its own in the tree, as in `caught`: what they called there is not what it calls.
    path = `${start.path}.${start.counter}!`
    slot = -1
    counter = 0
    const html = esc(instead(e))
    path = start.path
    counter = start.counter + 1
    return new SSRNode(html)
  }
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
  // (`open`: a value that failed did not close its place.)
  const place = { path, counter, slot, islandDepth, open }
  const saved = { context, state, region, hooks: { ...SSR_HOOKS } }
  const own: Region = { pending: new Set() }
  context = ctx
  state = r
  region = own
  path = at?.path ?? ''
  counter = at?.counter ?? 0
  slot = -1
  islandDepth = at?.depth ?? (ctx.root ? 1 : 0)
  SSR_HOOKS.suspend = suspend
  SSR_HOOKS.boundary = r ? boundary : undefined
  SSR_HOOKS.attempt = attempt
  // Each pass of the document starts the automatic image priority afresh.
  SSR_HOOKS.image = at ? undefined : { auto: true }
  // A render collects the state its stores hand to the browser.
  ctx.scope ??= { data: new Map<unknown, unknown>([[STATE_KEY, new Map()]]) }
  try {
    const scope = ctx.scope
    const show = (): string => esc(untrack(fn))
    const run = (): string => runInScope(scope, at ? () => runWithOwner(at.owner, show) : show)
    const html = storage ? storage.run(ctx, run) : run()
    // (Markup that an app kept from another visitor's page has the places of that one.)
    return { html: dropPlaces(html), pending: own.pending }
  } finally {
    ;({ context, state, region } = saved)
    ;({ path, counter, slot, islandDepth, open } = place)
    SSR_HOOKS.suspend = saved.hooks.suspend
    SSR_HOOKS.boundary = saved.hooks.boundary
    SSR_HOOKS.attempt = saved.hooks.attempt
    SSR_HOOKS.image = saved.hooks.image
  }
}

/** Renders `fn()` to an HTML string with `ctx` active. Pending promises render as nothing. */
export function renderToString(fn: () => unknown, ctx: RenderContext): string {
  return pass(ctx, null, fn).html
}

/** Renders again and again until nothing is pending. */
function complete(
  ctx: RenderContext,
  r: RenderState,
  fn: () => unknown,
  deadline: number,
  at?: Position,
): Maybe<string> {
  rendering++
  const again = (): Maybe<string> => {
    const mark = r.deferred.length
    const ids = r.ids
    const { html, pending } = pass(ctx, r, fn, at)
    if (pending.size === 0) return html
    // Regions found in a pass we're about to redo would be found again.
    r.deferred.length = mark
    r.ids = ids
    return settle(pending, deadline).then(again)
  }
  return thenOver(again, () => void rendering--)
}

/** Renders everything, waiting for all data: complete HTML (for prerendering and crawlers). */
export async function renderToStringAsync(
  fn: () => unknown,
  ctx: RenderContext,
  options: RenderOptions = {},
): Promise<string> {
  const r: RenderState = { stream: false, deferred: [], ids: 0, calls: new Map() }
  return complete(ctx, r, fn, Date.now() + (options.timeout ?? RENDER_TIMEOUT))
}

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
  return renderShell(fn, ctx, options)
}

/** `renderToStream`, with the stream at once when the shell waits for nothing. */
export function renderShell(
  fn: () => unknown,
  ctx: RenderContext,
  options: RenderOptions,
): Maybe<RenderStream> {
  const deadline = Date.now() + (options.timeout ?? RENDER_TIMEOUT)
  const r: RenderState = { stream: true, deferred: [], ids: 0, calls: new Map() }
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
  return whenHere(complete(ctx, r, fn, deadline), (shell) => ({
    shell,
    streaming: r.deferred.length > 0,
    chunks: chunks(),
  }))
}

/** A child of an island, rendered. A string or a number becomes an object that acts like it. */
function mark(child: unknown, first = true, last = true): object {
  const node: object = /^(?:string|number|bigint)$/.test(typeof child)
    ? Object(child)
    : new SSRNode(esc(child))
  marksOf.set(node, [first ? '<!--{-->' : '', last ? '<!--}-->' : ''])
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
    // What the island was given as children, once it has read them.
    let kids: unknown = only ? undefined : 'not read'
    // A client-only page's fallback is replaced, not hydrated: it renders as outside the island.
    if (only) html = typeof only === 'function' ? esc(only()) : ''
    else {
      const { image } = SSR_HOOKS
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
    }
    const catalog = ctx.resolveCatalog?.(id)
    ctx.islands.push(catalog ? { id, url, strategy, catalog } : { id, url, strategy })
    const write = (html: string): SSRNode => {
      // The children are HTML already: the browser finds them by their marks (`staticSlot`). A list: do not expect any.
      const none = nothing(kids)
      const tag = none ? undefined : childrenTag(html)
      const children = none ? kids : tag === undefined ? [etag(html)] : '{}'
      if (ctx.dev) warnOfPart(name, html)
      const data = escapeHtml(serializeProps(record, children, ctx.dev, name, ctx.propsWarn))
      const l = catalog ? ` data-l="${escapeHtml(catalog)}"` : ''
      // `data-u`: the browser makes a URL of `url` again. Without a value it takes the page's own, and renders.
      const u = only ? ' data-u' : record.url instanceof URL ? ' data-u="1"' : ''
      const s = `${strategy === 'visible' ? '' : ` data-s="${strategy}"`}${u}${tag === undefined ? '' : ` data-k="${tag}"`}`
      return new SSRNode(
        `<fyrqo-island data-c="${escapeHtml(url)}" data-e="${escapeHtml(name)}" data-p="${data}"${l}${s}>${html}</fyrqo-island>`,
      )
    }
    // Its tag is that of the whole children: with what came late among them.
    return waiting(html) ? new Late(() => write(filled(html))) : write(html)
  }
}
