/**
 * Where the code of an app changes an object or a list. A constant in Duoryn keeps the value that it began with, so one
 * that JavaScript may change stays JavaScript. Which object a line changes is not known, only what it looks like: every
 * place counts for each constant that has something of that look in it, except for what was made right there.
 */

import { type AnyNode, asNode, asNodes, isNode, unwrapTs } from '../ast.ts'
import { scopeNames } from '../routes.ts'
import { insideAlone } from '../rust/lists-alone.ts'
import type { Types } from '../targets/checker.ts'
import { holdsFunction, kindsOf, type Type } from '../targets/types.ts'
import { readsIn } from './held.ts'
import { nameOf, type Scan } from './scan.ts'

/** What a place changes: this field, the items of a list, what is in a `Map` or a `Set`, or something of any name. */
type What = { readonly field: string } | 'items' | 'entries' | 'any'

/** A place in a file that changes an object. */
export interface Change {
  readonly what: What
  /** Where the place is. */
  readonly at: number
  /** Where the name of the object is, which the checker is asked about. `undefined`: it has none. */
  readonly of: number | undefined
  /** The object's name when it is one at the top of the file, or is imported there. */
  readonly name: string | undefined
  /** Only the object of that name can be meant: it was made by its declaration. */
  readonly alone: boolean
  /** Where the name of the method is that changes it, which may be a field with a value. */
  readonly method: number | undefined
}

/** The methods that change a `Map` or a `Set`. */
const ENTERS = /^(set|add|delete|clear)$/
/** The methods that change the list that they are called on. */
const IN_PLACE = /^(push|pop|shift|unshift|splice|sort|reverse|fill|copyWithin)$/
/** The methods that give a new list. */
const COPIES = /^(map|filter|slice|concat|flatMap|flat|split|toSorted|toReversed|toSpliced)$/
/** The functions that change the object that they are given. */
const CHANGES_FIRST =
  /^(Object\.(assign|defineProperty|defineProperties|setPrototypeOf)|Reflect\.(set|defineProperty|deleteProperty|setPrototypeOf))$/
const MAKES =
  /^(Array\.(from|of)|Object\.(keys|values|entries|fromEntries)|JSON\.parse|structuredClone)$/

/** `Object.assign` of `Object.assign(a, b)`, or `''`. */
function calleeName(call: AnyNode): string {
  const callee = asNode(call.callee)
  if (callee?.type === 'Identifier') return nameOf(callee)
  const of = asNode(callee?.object)
  return callee?.type === 'MemberExpression' && of?.type === 'Identifier'
    ? `${nameOf(of)}.${memberName(callee) ?? ''}`
    : ''
}

/** The name in `a.name` and `a['name']`, or `undefined` for one that is worked out. */
function memberName(member: AnyNode): string | undefined {
  const property = asNode(member.property)
  if (!property || (member.computed === true && property.type !== 'Literal')) return undefined
  return nameOf(property)
}

/** The names that a pattern makes, with those that its defaults read. `[a[0]] = …` leaves `a` the list that it is. */
function namesIn(pattern: unknown): string[] {
  const names: string[] = []
  const look = (part: unknown): void => {
    if (Array.isArray(part)) for (const one of part) look(one)
    const node = asNode(part)
    if (!node || node.type === 'MemberExpression') return
    if (node.type === 'Identifier') names.push(nameOf(node))
    for (const [key, inner] of Object.entries(node)) if (key !== 'parent') look(inner)
  }
  look(pattern)
  return names
}

/** The names of a function, a block or the whole file. */
interface Names {
  readonly around: Names | undefined
  /** Whether all that a name ever holds was made where the name got it, for those of which that was seen. */
  readonly made: Map<string, boolean | undefined>
}

/** The places of one file. */
export class Changes {
  readonly places: Change[] = []
  private readonly file: Names = { around: undefined, made: new Map() }
  /** Those of the place that is looked at. */
  private names: Names = this.file
  /** The members that change something in an object that was made there, as `sums[kind].push` and `sums.all` do. */
  private readonly apart = new Set<unknown>()
  /** The names at the top of the file whose object gets another name, or is given to something. */
  private readonly handed = new Set<string>()
  /** The files that `import()` loads. */
  readonly loads: string[] = []
  /** Names that only read what they stand for, and the methods that are called. */
  private readonly reads = new Set<unknown>()
  private readonly called = new Set<unknown>()
  /** A getter has the object that it belongs to. */
  private hasGetters = false

  constructor(
    program: unknown,
    private readonly scan: Scan,
  ) {
    const known = new Map<AnyNode, Names>()
    this.each(program, known, (node) => this.binds(node))
    this.each(program, known, ({ body }) => {
      if (Array.isArray(body))
        for (const member of insideAlone(asNodes(body))) this.apart.add(member)
    })
    this.each(program, known, (node) => this.changes(node))
    this.each(program, known, (node) => this.hands(node))
  }

  /** Calls `visit` for each node, with the names of its place. */
  private each(node: unknown, known: Map<AnyNode, Names>, visit: (node: AnyNode) => void): void {
    if (Array.isArray(node)) for (const one of node) this.each(one, known, visit)
    if (!isNode(node)) return
    const around = this.names
    const own = known.has(node) ? [] : scopeNames(node)
    const inner =
      known.get(node) ??
      (own.length ? { around, made: new Map(own.map((name) => [name, undefined])) } : around)
    known.set(node, inner)
    this.names = inner
    visit(node)
    for (const [key, part] of Object.entries(node))
      if (key !== 'parent') this.each(part, known, visit)
    this.names = around
  }

  /** Whether something else than `name`, which is at the top of the file, may have its object as well. */
  isHandedOn(name: string): boolean {
    return this.hasGetters || this.handed.has(name)
  }

  /** Notes which names hand their object on. What is around a name comes before it. */
  private hands(node: AnyNode): void {
    const callee = asNode(node.type === 'TaggedTemplateExpression' ? node.tag : node.callee)
    if (callee) this.called.add(unwrapTs(callee))
    if (node.type === 'ImportExpression') {
      const from = asNode(node.source)?.value
      // Whatever it loads.
      this.loads.push(typeof from === 'string' ? from : '.')
    }
    if (node.type === 'Property' && /^[gs]et$/.test(String(node.kind))) this.hasGetters = true
    for (const read of readsIn(node, this.called)) this.reads.add(read)
    if (node.type !== 'Identifier' || this.reads.has(node)) return
    const name = nameOf(node)
    if (this.home(name) === this.file) this.handed.add(name)
  }

  /** The names among which `name` is here. */
  private home(name: string): Names {
    let names = this.names
    while (names.around && !names.made.has(name)) names = names.around
    return names
  }

  /** The offsets that the checker has to know the types of. */
  get offsets(): number[] {
    return this.places.flatMap(({ of, method }) => [of, method].filter((at) => at !== undefined))
  }

  private holds(names: readonly string[], isMade: boolean): void {
    for (const name of names) {
      const { made } = this.home(name)
      made.set(name, isMade && made.get(name) !== false)
    }
  }

  private binds(node: AnyNode): void {
    if (Array.isArray(node.params)) this.holds(namesIn(node.params), false)
    // One of a block is the same as that of the function around it.
    if (node.type === 'VariableDeclaration' && node.kind === 'var')
      for (const { id } of asNodes(node.declarations)) this.holds(namesIn(id), false)
    if (node.type === 'CatchClause') this.holds(namesIn(node.param), false)
    if (/^For(Of|In)Statement$/.test(node.type)) this.holds(namesIn(node.left), false)
    const isAssignment = node.type === 'AssignmentExpression'
    if (node.type !== 'VariableDeclarator' && !isAssignment) return
    const to = asNode(isAssignment ? node.left : node.id)
    const value = asNode(isAssignment ? node.right : node.init)
    if (to?.type === 'MemberExpression') return
    if (to?.type !== 'Identifier') this.holds(namesIn(to), false)
    else if (value) this.holds([nameOf(to)], this.isMade(value))
  }

  /** Whether a value is a new object or list, which nothing else holds. */
  private isMade(value: AnyNode): boolean {
    const node = unwrapTs(value)
    switch (node.type) {
      case 'ArrayExpression':
      case 'ObjectExpression':
      case 'NewExpression':
      case 'Literal':
      case 'TemplateLiteral':
        return true
      case 'ConditionalExpression': {
        const [yes, no] = [asNode(node.consequent), asNode(node.alternate)]
        return !!yes && !!no && this.isMade(yes) && this.isMade(no)
      }
      case 'CallExpression': {
        if (MAKES.test(calleeName(node))) return true
        const callee = asNode(node.callee)
        const name = callee?.type === 'MemberExpression' ? memberName(callee) : undefined
        if (COPIES.test(name ?? '')) return true
        const on = asNode(callee?.object)
        // `[...xs].sort()` gives the list that it sorts.
        return IN_PLACE.test(name ?? '') && !!on && this.isMade(on)
      }
      default:
        return false
    }
  }

  private changes(node: AnyNode): void {
    switch (node.type) {
      case 'AssignmentExpression':
      case 'ForOfStatement':
      case 'ForInStatement':
        this.targets(node.left)
        break
      case 'UpdateExpression':
        this.targets(node.argument)
        break
      case 'UnaryExpression':
        if (node.operator === 'delete') this.targets(node.argument)
        break
      case 'MemberExpression':
        // Also without a call: `Array.prototype.sort.call(xs)`.
        if (IN_PLACE.test(memberName(node) ?? '') && !this.apart.has(node))
          this.add('items', node, node.object, node.computed ? undefined : asNode(node.property))
        if (ENTERS.test(memberName(node) ?? '') && !this.apart.has(node))
          this.add('entries', node, node.object, node.computed ? undefined : asNode(node.property))
        break
      case 'CallExpression':
        if (CHANGES_FIRST.test(calleeName(node))) this.add('any', node, asNodes(node.arguments)[0])
    }
  }

  /** The fields that get a value in the target of an assignment, which may be a pattern. */
  private targets(target: unknown): void {
    const node = asNode(target)
    switch (node?.type) {
      case 'MemberExpression': {
        if (this.apart.has(node)) break
        const name = memberName(node)
        const isIndex = name === undefined || /^(\d+|length)$/.test(name)
        this.add(isIndex ? 'any' : { field: name }, node, node.object)
        break
      }
      case 'ArrayPattern':
        for (const item of asNodes(node.elements)) this.targets(item)
        break
      case 'ObjectPattern':
        for (const property of asNodes(node.properties))
          this.targets(property.type === 'RestElement' ? property : property.value)
        break
      case 'AssignmentPattern':
        this.targets(node.left)
        break
      case 'RestElement':
        this.targets(node.argument)
        break
      default:
        // `(a.b as number) = 1`. A name alone and a declaration have none.
        if (node?.expression) this.targets(node.expression)
    }
  }

  private add(what: What, at: AnyNode, object: unknown, method?: AnyNode): void {
    const found = asNode(object)
    const of = found && unwrapTs(found)
    if (!of || of.type === 'ThisExpression' || (of.type !== 'Identifier' && this.isMade(of))) return
    const own = of.type === 'Identifier' ? nameOf(of) : undefined
    const home = own === undefined ? undefined : this.home(own)
    const isMade = own !== undefined && home?.made.get(own) === true
    const isTop =
      own !== undefined &&
      home === this.file &&
      (this.scan.constants.has(own) || this.scan.imports.has(own))
    if (isMade && !isTop) return
    const property =
      of.type === 'MemberExpression' && !of.computed ? asNode(of.property) : undefined
    this.places.push({
      what,
      at: at.start,
      of: own === undefined ? property?.start : of.start,
      name: isTop ? own : undefined,
      alone: isMade,
      method: method?.start,
    })
  }
}

/** The lists and records in a type, itself included. */
function partsOf(type: Type, out = new Set<Type>()): Set<Type> {
  if (out.has(type)) return out
  if (type.is === 'maybe') return partsOf(type.of, out)
  if (type.is === 'instance') return partsOf(type.of, out)
  if (!/^(list|record|table|keyed)$/.test(type.is)) return out
  out.add(type)
  if ('of' in type) return partsOf(type.of, out)
  if (type.is !== 'record') return out
  for (const field of type.fields.values()) partsOf(field, out)
  return out
}

/** What is no plain object and no list: TypeScript lets no constant be used as one. */
const APART = /^(a function|an object with methods|an enum|an error)$/

/** The items of a list, or the places of a tuple. */
const itemsIn = (type: Type): readonly Type[] | undefined => {
  if (type.is === 'list') return [type.of]
  return type.is === 'record' && type.tuple ? [...type.fields.values()] : undefined
}

/**
 * Whether a value that TypeScript takes for a `seen` may be the `part` of a constant. A place may say less of it than the
 * constant does, such as `string | number` of a text, and nothing that would not be true of it.
 */
function maybeOne(seen: Type | undefined, part: Type, before: readonly Type[] = []): boolean {
  if (!seen || seen.is === 'param' || seen.is === 'json') return true
  if (seen.is === 'unclear') return !APART.test(seen.what)
  if (seen.is === 'maybe') return part.is === 'nothing' || maybeOne(seen.of, part, before)
  if (seen.is === 'instance') return maybeOne(seen.of, part, before)
  if (part.is === 'instance') return maybeOne(seen, part.of, before)
  if (part.is === 'maybe') return maybeOne(seen, part.of, before)
  if (seen.is === 'never' || part.is === 'never' || before.includes(seen)) return true
  const around = [...before, seen]
  const [kinds, own] = [kindsOf(seen), kindsOf(part)]
  if (kinds.length && own.length) return own.some((kind) => kinds.includes(kind))
  const [items, places] = [itemsIn(seen), itemsIn(part)]
  if (items && places) {
    // TypeScript takes no `readonly` list where one is changed.
    if (part.is === 'list' && part.fixed && !(seen.is === 'list' && seen.fixed)) return false
    return items.every((item, i) => {
      const other = part.is === 'list' ? part.of : places[i]
      const all = seen.is === 'list' ? places : other ? [other] : []
      return all.every((one) => maybeOne(item, one, around))
    })
  }
  if (items || places) return false
  if (seen.is === 'table' && part.is === 'table') return maybeOne(seen.of, part.of, around)
  // An object may be used as a table, and one that a table is taken for has fields that it may have.
  if (seen.is === 'table' && part.is === 'record')
    return [...part.fields.values()].every(
      (of) => of.is === 'nothing' || maybeOne(seen.of, of, around),
    )
  if (seen.is === 'record' && part.is === 'table')
    return [...seen.fields.values()].every((of) => lacks(of) || maybeOne(of, part.of, around))
  if (seen.is === 'keyed' && part.is === 'keyed')
    return (
      seen.map === part.map && maybeOne(seen.key, part.key) && maybeOne(seen.of, part.of, around)
    )
  if (seen.is !== 'record' || part.is !== 'record') return seen.is === part.is
  return [...seen.fields].every(([name, type]) => {
    const other = part.fields.get(name)
    return other ? maybeOne(type, other, around) : lacks(type)
  })
}

/** Whether an object with a field of this type may be without it. */
const lacks = ({ is }: Type): boolean => is === 'maybe' || is === 'nothing'

const hasField = (part: Type, name: string): boolean =>
  part.is === 'table' || (part.is === 'record' && part.fields.has(name))

/** What is in a constant without the object itself, which has a function that gets it as `this` or hands it on. */
function insideOf(type: Type): Set<Type> {
  const parts = partsOf(type)
  if (holdsFunction(type)) return parts
  const [own] = parts
  const inside = new Set<Type>()
  if (own && 'of' in own) partsOf(own.of, inside)
  if (own?.is === 'record') for (const field of own.fields.values()) partsOf(field, inside)
  return inside
}

/**
 * Whether the place may change something in a constant of the type `type`. `isIt`: it names the constant. `isHeld`: nothing
 * else has the object itself (`held.ts`).
 */
export function mayChange(
  change: Change,
  types: Types,
  type: Type,
  isIt: boolean,
  isHeld: boolean,
): boolean {
  const parts = [...(isHeld && !isIt ? insideOf(type) : partsOf(type))]
  if (parts.length === 0) return false
  // The code of an own class says itself what its `bag.add(row)` changes.
  if (change.method !== undefined && types.method(change.method)) return false
  // `page.sort` may be a field with a text.
  const method = change.method === undefined ? undefined : types.at(change.method)
  if (method && !/^(unclear|param|function)$/.test(method.is)) return false
  if (change.name !== undefined && isIt) return true
  if (change.alone) return false
  const { what, of } = change
  const seen = of === undefined ? undefined : types.at(of)
  return parts.some((part) => {
    if ((what === 'entries') !== (part.is === 'keyed')) return false
    if (what === 'items' && part.is !== 'list' && !(part.is === 'record' && part.tuple))
      return false
    if (typeof what === 'object' && !hasField(part, what.field)) return false
    return maybeOne(seen, part)
  })
}

/**
 * The same for a value of the type `type` that is at `fields` of a constant whose own type is not known in full: any
 * object that may have such a field may be the constant.
 */
export function mayChangeField(
  change: Change,
  types: Types,
  { fields, type }: { readonly fields: readonly string[]; readonly type: Type },
  isIt: boolean,
): boolean {
  if (change.name !== undefined && isIt) return true
  if (mayChange(change, types, type, false, false)) return true
  const { what, of, alone } = change
  if (
    alone ||
    what === 'items' ||
    what === 'entries' ||
    (what !== 'any' && !fields.includes(what.field))
  )
    return false
  let seen = of === undefined ? undefined : types.at(of)
  while (seen?.is === 'maybe') seen = seen.of
  return !seen || /^(unclear|param|record|instance|table|never)$/.test(seen.is)
}
