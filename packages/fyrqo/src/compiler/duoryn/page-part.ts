/**
 * A route file of a page on its way to Duoryn: what `+page.tsx` or `+layout.tsx` adds to a page, as one function of the
 * request. Its loader, its `head` and its component run in it one after the other, so that no value is passed on between
 * them. The document around it is not here (`cli/duo-pages.ts`).
 */

import { type EmitContext, Emitter, type Node, type Scope } from '../rust/emit.ts'
import { bindBehind } from '../rust/request.ts'
import type { Contexts } from '../targets/checker.ts'
import { type Fn, held, type Taken, type Value } from '../targets/form.ts'
import { called, named } from '../targets/made.ts'
import type { Refusal } from '../targets/rule.ts'
import type { Input } from './endpoint.ts'
import { showing } from './handed-on.ts'
import { isFound, linkOf, type Source } from './links.ts'
import { DUORYN } from './rules.ts'
import type { Item } from './scan.ts'
import { FORM, formOf, given, SEARCH, SENT, searchOf } from './search.ts'
import { isTree } from './steps.ts'

/** What the build knows of a route file of a page from running it. */
export interface PageFile {
  /** `inside`: a `+loading` page, which stands in the place of a page that only the browser draws. */
  readonly kind: 'page' | 'layout' | 'inside'
  /** It exports a loader. */
  readonly loader: boolean
  /** Its `head` is a function. Any other is the same for all requests, so the build has it. */
  readonly head: boolean
  /** It has a `+loading` page, which visitors see while a component of the page waits. */
  readonly loading?: boolean
  /** It is the page of an error. */
  readonly failure?: boolean
  /** Only the browser draws it (`ssr = false`). `filled`: it has a `+loading` page, which visitors see until then. */
  readonly apart?: { readonly filled: boolean }
}

/** The name in the form of what a page or a layout adds. No code can have it. */
export const PAGE_PART_NAME = '+part'
/** The same page behind its action, whose data it takes. */
export const PAGE_AFTER_NAME = '+after'

/** Whether the function at `path` is what a page or a layout adds. */
export const isPagePart = (path: string): boolean => /^\d+ \+(?:part|after)$/.test(path)

/** What an error page gets besides what every page has of the request. Only an error in development has a `stack`. */
const FAILURE: Readonly<Record<string, Value>> = {
  status: { op: 'failure', of: 'status' },
  message: { op: 'failure', of: 'message' },
  stack: { op: 'undefined' },
}

/** What stands inside of a layout. */
const CHILDREN: Value = { op: 'helper', name: 'children', last: true }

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

/** The `head` of an error page as a function of the error, which is the `data` that it is given beside the request. */
function ofFailure(head: Node, refuse: Refuse): Node {
  const [given]: Node[] = head.params
  const properties: Node[] = given?.type === 'ObjectPattern' ? given.properties : []
  const data = properties.find((one) => !one.computed && one.key?.name === 'data')
  if (!given || (properties.length > 0 && !data)) return head
  const others = properties.filter((one) => one !== data)
  if (data?.value.type === 'Identifier' && others.length === 0)
    return { ...head, params: [data.value] }
  if (data?.value.type !== 'ObjectPattern')
    return refuse(DUORYN.builtin('this form of the properties'), given.start)
  return { ...head, params: [{ ...given, properties: [...others, ...data.value.properties] }] }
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
    own: loads,
    failure,
    apart: alone,
  }: Pick<PageFile, 'kind' | 'failure' | 'apart'> & {
    island: Omit<NonNullable<PartValue['island']>, 'sent'> | undefined
    search: boolean
    /** The page is the one behind its action. It tells whether that gives anything, by the place of `form`. */
    after?: ((at: number) => boolean) | undefined
    /** The loader as a function of its own. */
    own: { readonly path: string; readonly context: Contexts }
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
  // The browser gets all of it, whatever the page names.
  const all = island && after ? em.uid('__sent') : undefined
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
    if (of.params.length !== loads.context.size) return { takes, gives }
    const fn = { kind: 'fn', ...loads, async: of.async === true, params: 0 } as const
    const call = called(of, named(of, 'loader'), context ? [named(of, '\0ctx')] : [])
    em.waited.add(call)
    return { takes: [], gives: em.ownCall(call, fn, inner) }
  }
  const loaded: Value = loader ? held(data) : { op: 'undefined' }
  const props: Readonly<Record<string, Value>> = failure
    ? FAILURE
    : kind === 'page'
      ? { data: loaded, [FORM]: sent ? held(form) : { op: 'undefined' }, ...searched }
      : { data: loaded, children: CHILDREN }
  const gives: Value = {
    op: 'part',
    data,
    loader: loader && { value: load(loader.node), at: loader.at },
    head:
      head &&
      (failure ? body(ofFailure(head.node, refuse), FAILURE) : body(head.node, { data: loaded })),
    shown: alone
      ? { takes: [], gives: alone.filled ? CHILDREN : { op: 'undefined' } }
      : body(shown.node, props),
    island: island && { ...island, sent: all },
    at: shown.at,
  }
  const fn: Fn = {
    name: after ? PAGE_AFTER_NAME : PAGE_PART_NAME,
    params: [
      ...(asked ? [SEARCH] : []),
      ...(sent ? [form] : []),
      ...(all ? [all] : []),
      ...(kind === 'layout' || alone?.filled ? ['children'] : []),
    ],
    body: { takes: [], does: { gives, ending: { from: 'function' } }, calls: true },
    waits: false,
    at: shown.at,
  }
  return {
    fn,
    inputs: [asked, sent, all ? ({ part: SENT, at: shown.at } as const) : undefined].filter(
      (of) => of !== undefined,
    ),
  }
}

/** What of a page or a layout runs before any of it is drawn: its `loader` and its `head`. */
export function earlierIn({ body: { does } }: Fn): unknown {
  const part = 'gives' in does ? does.gives : undefined
  return part?.op === 'part' ? [part.loader, part.head] : undefined
}
