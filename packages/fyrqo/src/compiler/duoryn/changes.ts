/**
 * Where the code of an app changes an object or a list. A constant in Duoryn keeps the value that it began with, so one
 * that JavaScript may change stays JavaScript. Which object a line changes is not known, only what it looks like: every
 * place counts for each constant that has something of that look in it, except for what was made right there.
 */

import { type AnyNode, asNode, asNodes, unwrapTs } from '../ast.ts'
import type { Types } from '../targets/checker.ts'
import type { RecordType, Type } from '../targets/types.ts'
import { each, nameOf, type Scan } from './scan.ts'

/** What a place changes: this field, the items of a list, or something of any name. */
type What = { readonly field: string } | 'items' | 'any'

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
}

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

/** The names that a pattern makes, with those that its defaults read. */
function namesIn(pattern: unknown): string[] {
  const names: string[] = []
  each(pattern, (part) => {
    if (part.type === 'Identifier') names.push(nameOf(part))
  })
  return names
}

/** The places of one file. */
export class Changes {
  readonly places: Change[] = []
  /** Whether all that a name of the file ever holds was made where the name got it. */
  private readonly made = new Map<string, boolean>()

  constructor(
    program: unknown,
    private readonly scan: Scan,
  ) {
    each(program, (node) => this.binds(node))
    each(program, (node) => this.changes(node))
  }

  /** The offsets that the checker has to know the types of. */
  get names(): number[] {
    return this.places.flatMap(({ of }) => (of === undefined ? [] : [of]))
  }

  private holds(names: readonly string[], isMade: boolean): void {
    for (const name of names) this.made.set(name, isMade && this.made.get(name) !== false)
  }

  private binds(node: AnyNode): void {
    if (Array.isArray(node.params)) this.holds(namesIn(node.params), false)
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
        if (IN_PLACE.test(memberName(node) ?? '')) this.add('items', node, node.object)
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

  private add(what: What, at: AnyNode, object: unknown): void {
    const found = asNode(object)
    const of = found && unwrapTs(found)
    if (!of || of.type === 'ThisExpression' || (of.type !== 'Identifier' && this.isMade(of))) return
    const own = of.type === 'Identifier' ? nameOf(of) : undefined
    const isMade = own !== undefined && this.made.get(own) === true
    const isTop = own !== undefined && (this.scan.constants.has(own) || this.scan.imports.has(own))
    if (isMade && !isTop) return
    const property =
      of.type === 'MemberExpression' && !of.computed ? asNode(of.property) : undefined
    this.places.push({
      what,
      at: at.start,
      of: own === undefined ? property?.start : of.start,
      name: isTop ? own : undefined,
      alone: isMade,
    })
  }
}

/** The lists and records in a type, itself included. */
function partsOf(type: Type, out = new Set<Type>()): Set<Type> {
  if (out.has(type)) return out
  if (type.is === 'maybe') return partsOf(type.of, out)
  if (type.is !== 'list' && type.is !== 'record') return out
  out.add(type)
  if (type.is === 'list') return partsOf(type.of, out)
  for (const field of type.fields.values()) partsOf(field, out)
  return out
}

/** What is no plain object and no list: TypeScript lets no constant be used as one. */
const APART = /^(a function|an object with methods|an enum|an error|a tuple)$/

/** Whether a value that TypeScript takes for a `seen` may be the `part` of a constant. */
function maybeOne(seen: Type | undefined, part: Type, before: readonly Type[] = []): boolean {
  if (!seen) return true
  if (seen.is === 'unclear') return !APART.test(seen.what)
  if (seen.is === 'maybe') return maybeOne(seen.of, part, before)
  if (part.is === 'maybe') return maybeOne(seen, part.of, before)
  if (seen.is === 'never' || part.is === 'never') return true
  if (seen.is === 'list' && part.is === 'list') return maybeOne(seen.of, part.of, before)
  if (seen.is !== 'record' || part.is !== 'record') return seen.is === part.is
  if (before.includes(seen)) return true
  return [...seen.fields].every(([name, type]) => {
    const other = part.fields.get(name)
    return other ? maybeOne(type, other, [...before, seen]) : type.is === 'maybe'
  })
}

const hasField = (part: Type, name: string): part is RecordType =>
  part.is === 'record' && part.fields.has(name)

/** Whether the place may change something in a constant of the type `type`. `isIt`: it names the constant. */
export function mayChange(change: Change, types: Types, type: Type, isIt: boolean): boolean {
  const parts = [...partsOf(type)]
  if (parts.length === 0) return false
  if (change.name !== undefined && isIt) return true
  if (change.alone) return false
  const { what, of } = change
  const seen = of === undefined ? undefined : types.at(of)
  return parts.some((part) => {
    if (what === 'items' && part.is !== 'list') return false
    if (typeof what === 'object' && !hasField(part, what.field)) return false
    return maybeOne(seen, part)
  })
}
