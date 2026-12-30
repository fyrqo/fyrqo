/**
 * A route file of a page on its way to Duoryn: what `+page.tsx` or `+layout.tsx` adds to a page, as one function of the
 * request. Its loader, its `head` and its component run in it one after the other, so that no value is passed on between
 * them. The document around it is not here (`cli/duo-pages.ts`).
 */

import { type EmitContext, Emitter, type Node, type Scope } from '../rust/emit.ts'
import { bindBehind } from '../rust/request.ts'
import { type Fn, held, type Taken, type Value } from '../targets/form.ts'
import type { Refusal } from '../targets/rule.ts'
import type { Input } from './endpoint.ts'
import { showing } from './handed-on.ts'
import { isFound, linkOf, type Source } from './links.ts'
import { called, named } from './made.ts'
import { DUORYN } from './rules.ts'
import type { Item } from './scan.ts'
import { FORM, formOf, given, SEARCH, searchOf } from './search.ts'
import { isTree } from './steps.ts'

/** What the build knows of a route file of a page from running it. */
export interface PageFile {
  readonly kind: 'page' | 'layout'
  /** It exports a loader. */
  readonly loader: boolean
  /** Its `head` is a function. Any other is the same for all requests, so the build has it. */
  readonly head: boolean
  /** It has a `+loading` page, which visitors see while a component of the page waits. */
  readonly loading?: boolean
  /** It is the error page of addresses without a route. */
  readonly nowhere?: boolean
}

/** The name in the form of what a page or a layout adds. No code can have it. */
export const PAGE_PART_NAME = '+part'
/** The same page behind its action, whose data it takes. */
export const PAGE_AFTER_NAME = '+after'

/** Whether the function at `path` is what a page or a layout adds. */
export const isPagePart = (path: string): boolean => /^\d+ \+(?:part|after)$/.test(path)

/** What an error page gets where there is no route, besides what every page has of the request. */
const NOT_FOUND: Readonly<Record<string, Value>> = {
  status: { op: 'number', value: 404 },
  message: { op: 'text', value: 'Not found' },
  stack: { op: 'undefined' },
}

type PartValue = Extract<Value, { op: 'part' }>

type Refuse = (refusal: Refusal, at: number) => never

/** The exports that a part is made of, which have to be functions of the file itself. */
interface Parts {
  readonly shown: Item
  readonly loader: Item | undefined
  readonly head: Item | undefined
}

export function partsIn(source: Source, file: PageFile, refuse: Refuse): Parts {
  const { scan } = source
  const item = (name: string): Item => {
    const local = scan.exports.get(name)
    const found = local === undefined ? undefined : scan.functions.get(local)
    if (found) return found
    const at = local === undefined ? undefined : scan.constants.get(local)?.at
    return refuse(DUORYN.pageFunction(name), at ?? 0)
  }
  /** The component, also when it is one of another file. */
  const shown = (): Item => {
    const local = scan.exports.get('default')
    const taken = local === undefined ? undefined : scan.imports.get(local)
    const link = local !== undefined && taken ? linkOf(source, local) : undefined
    if (local === undefined || !link || !isFound(link)) return item('default')
    const { functions, islands } = link.in.scan
    const at = taken?.at ?? 0
    if (islands.has(link.name))
      return refuse(DUORYN.pagePart(`The island \`<${link.name}>\` of another file`), at)
    const node = functions.get(link.name)?.node
    const layout = file.kind === 'layout'
    const own = node && showing(local, node, at, { loader: file.loader, layout })
    return own ?? refuse(DUORYN.pageFunction('default'), at)
  }
  return {
    shown: shown(),
    loader: file.loader ? item('loader') : undefined,
    head: file.head ? item('head') : undefined,
  }
}

/** What a page or a layout adds to the page, as a function that is given the page inside of it. */
export function partOf(
  ctx: EmitContext,
  scope: Scope,
  { shown, loader, head }: Parts,
  {
    kind,
    search,
    island,
    after,
    apart,
    nowhere,
  }: Pick<PageFile, 'kind' | 'nowhere'> &
    Pick<PartValue, 'island'> & {
      search: boolean
      /** The page is the one behind its action. It tells whether that gives anything, by the place of `form`. */
      after?: ((at: number) => boolean) | undefined
      /** The loader as a function of its own. */
      apart: { readonly path: string; readonly context: ReadonlySet<number> }
    },
  refuse: Refuse,
): { fn: Fn; inputs: Input[] } {
  const inner = scope.child()
  inner.set('\0ctx', { kind: 'ctx', variable: 'ctx' })
  const em = new Emitter(ctx, { async: true, ret: [{ kind: 'own' }], island: !!island })
  const data = em.uid('__data')
  const body = (fn: Node, values: Readonly<Record<string, Value>>): Taken => {
    const own = inner.child()
    const bound = given(em, fn, own, values, refuse)
    return { takes: bound.takes, gives: em.fnBodyValue(bound.fn, own) }
  }
  const asked = search
    ? searchOf([...(loader ? [loader.node] : []), shown.node], refuse)
    : undefined
  const posted = after && formOf(shown.node, refuse)
  const sent = posted && after(posted.at) ? posted : undefined
  const form = em.uid('__form')
  const searched = asked === undefined ? {} : { search: held(SEARCH) }
  const load = (of: Node): Taken => {
    // The page waits for what a loader gives, also for the promise of another function.
    em.waited.add(of)
    if (asked) return body(of, searched)
    const own = inner.child()
    const [context, more] = of.params
    if (more) refuse(DUORYN.builtin('this form of the context'), more.start)
    const takes = context ? (bindBehind(em, context, '', own) ?? []) : []
    const gives = em.fnBodyValue(of, own)
    if (gives.op !== 'body' || isTree(gives.label, gives.steps)) return { takes, gives }
    // A block of Duoryn has no way out but its end, and a function has.
    if (of.params.length !== apart.context.size) return { takes, gives }
    const fn = { kind: 'fn', ...apart, async: of.async === true, params: 0 } as const
    const call = called(of, named(of, 'loader'), context ? [named(of, '\0ctx')] : [])
    em.waited.add(call)
    return { takes: [], gives: em.ownCall(call, fn, inner) }
  }
  const loaded: Value = loader ? held(data) : { op: 'undefined' }
  const props: Readonly<Record<string, Value>> = nowhere
    ? NOT_FOUND
    : kind === 'page'
      ? { data: loaded, [FORM]: sent ? held(form) : { op: 'undefined' }, ...searched }
      : { data: loaded, children: { op: 'helper', name: 'children', last: true } }
  const gives: Value = {
    op: 'part',
    data,
    loader: loader && { value: load(loader.node), at: loader.at },
    head: head && body(head.node, { data: loaded }),
    shown: body(shown.node, props),
    island,
    at: shown.at,
  }
  const fn: Fn = {
    name: after ? PAGE_AFTER_NAME : PAGE_PART_NAME,
    params:
      kind === 'layout' ? ['children'] : [...(asked ? [SEARCH] : []), ...(sent ? [form] : [])],
    body: { takes: [], does: { gives, ending: { from: 'function' } }, calls: true },
    waits: false,
    at: shown.at,
  }
  return { fn, inputs: [asked, sent].filter((of) => of !== undefined) }
}

/** What of a page or a layout runs before any of it is drawn: its `loader` and its `head`. */
export function earlierIn({ body: { does } }: Fn): unknown {
  const part = 'gives' in does ? does.gives : undefined
  return part?.op === 'part' ? [part.loader, part.head] : undefined
}
