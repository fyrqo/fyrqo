/**
 * Variables that hold nothing but numbers: `for (let i = 0; i < n; i++) sum += i * i`. A `fyrqo::Value` says of itself
 * what it holds, which each step of a loop would ask again. The Rust build keeps such a variable as an `f64`, the number
 * that JavaScript has, so it gives the same results, also where they are not exact.
 */
import { type AnyNode, asNode, asNodes, isNode, some, unwrapTs } from '../ast.ts'
import { nameOf, patternNames, scopeNames, visit } from '../routes.ts'
import { methodOf } from '../targets/methods.ts'
import type { Scope } from './emit.ts'
import { knownOf } from './known.ts'
import { COUNTING_LOOPS } from './nodes.ts'

/**
 * The most that is added to a whole number at once. An `f64` stops growing by it where it is still far from the end of
 * 64 bits: at 2^62 the next number is 1024 away, and half of that is rounded back.
 */
const STEP = 512

/** What a name of the function holds. */
interface Held {
  /** Its declaration with a value. What gets one in another way, such as a parameter, may hold anything. */
  declarator?: AnyNode
  /** The values it gets, each with the names that count where it is written. */
  readonly values: { value: AnyNode; names: Names }[]
  /** It gets only numbers after that, and only whole ones, as far as is known by now. */
  number: boolean
  whole: boolean
}

/** The names of a block, and of those around it. */
class Names {
  private readonly own: ReadonlyMap<string, Held>
  constructor(
    names: readonly string[],
    private readonly around?: Names,
  ) {
    this.own = new Map(names.map((n) => [n, { values: [], number: true, whole: true }]))
  }
  get(name: string): Held | undefined {
    return this.own.get(name) ?? this.around?.get(name)
  }
  get all(): Held[] {
    return [...this.own.values()]
  }
}

const integer = (node: AnyNode): number | undefined =>
  node.type === 'Literal' && typeof node.value === 'number' && Number.isSafeInteger(node.value)
    ? node.value
    : undefined

const isStep = (node: AnyNode): boolean => (integer(node) ?? STEP + 1) <= STEP

/** Reads what the names of a function hold. `scope`: the names around its statements. */
class Reader {
  readonly held: Held[] = []
  constructor(private readonly scope: Scope) {}

  read(node: AnyNode, around: Names | undefined): void {
    const block = node.type === 'FunctionBody' ? { ...node, type: 'BlockStatement' } : node
    const names = new Names(scopeNames(block), around)
    this.held.push(...names.all)
    this.takes(node, names)
    visit(node, (child) => {
      if (child.type === 'VariableDeclaration' && child.kind !== 'var')
        for (const d of asNodes(child.declarations)) this.declares(d, names)
      if (/Function|Statement$|^CatchClause$|^FunctionBody$/.test(child.type)) {
        this.read(child, names)
        return false
      }
      this.takes(child, names)
      return undefined
    })
  }

  private declares(d: AnyNode, names: Names): void {
    const held = names.get(nameOf(d.id) ?? '')
    const value = asNode(d.init)
    if (!held || !value) return
    held.declarator = d
    held.values.push({ value, names })
  }

  /** Notes what `node` itself gives a name. */
  private takes(node: AnyNode, names: Names): void {
    const target = asNode(node.type === 'UpdateExpression' ? undefined : node.left)
    if (!target || !/^(AssignmentExpression|ForOfStatement|ForInStatement)$/.test(node.type)) return
    const held = names.get(nameOf(unwrapTs(target)) ?? '')
    const right = asNode(node.right)
    if (!held || !right || node.type !== 'AssignmentExpression') {
      for (const name of patternNames(target, [])) this.gives(names.get(name), false, false)
      return
    }
    switch (node.operator) {
      case '=':
        held.values.push({ value: right, names })
        return
      case '+=':
        if (isStep(right)) return
        held.whole = false
        held.values.push({ value: right, names })
        return
      case '-=':
        this.gives(held, true, isStep(right))
        return
      case '*=':
      case '/=':
      case '%=':
        this.gives(held, true, false)
        return
      default:
        this.gives(held, false, false)
    }
  }

  private gives(held: Held | undefined, number: boolean, whole: boolean): void {
    if (!held) return
    held.number &&= number
    held.whole &&= whole
  }

  /** Whether `node` always gives a number. */
  isNumber(node: AnyNode, names: Names): boolean {
    const e = unwrapTs(node)
    const is = (n: unknown): boolean => isNode(n) && this.isNumber(n, names)
    switch (e.type) {
      case 'Identifier': {
        const held = names.get(nameOf(e) ?? '')
        return held ? !!held.declarator && held.number : knownOf(e, this.scope) === 'number'
      }
      case 'BinaryExpression':
        return e.operator === '+' ? is(e.left) && is(e.right) : /^[-*/%]/.test(String(e.operator))
      case 'UnaryExpression':
        return e.operator === '-' || e.operator === '+'
      case 'ConditionalExpression':
        return is(e.consequent) && is(e.alternate)
      case 'LogicalExpression':
        return is(e.left) && is(e.right)
      case 'CallExpression': {
        const callee = asNode(e.callee)
        const f = callee && unwrapTs(callee)
        const of = f?.type === 'MemberExpression' ? asNode(f.object) : f
        if (!of || !names.get(nameOf(unwrapTs(of)) ?? ''))
          return knownOf(e, this.scope) === 'number'
        // Of a name of the function only the method says what it gives.
        const method =
          f?.type === 'MemberExpression' && !f.computed ? nameOf(f.property) : undefined
        return method !== undefined && methodOf(method)?.gives === 'number'
      }
      default:
        return e.type === 'Literal' && typeof e.value === 'number'
    }
  }

  /** Whether `node` gives a whole number, no larger than those a variable gets step by step, and never `-0`. */
  isWhole(node: AnyNode, names: Names): boolean {
    const e = unwrapTs(node)
    if (integer(e) !== undefined) return true
    if (e.type === 'Identifier') {
      const held = names.get(nameOf(e) ?? '')
      return !!held?.declarator && held.whole
    }
    const [left, right] = [asNode(e.left), asNode(e.right)]
    if (e.type === 'BinaryExpression' && left && right && /^[-+]$/.test(String(e.operator)))
      return (
        (isStep(right) && this.isWhole(left, names)) || (isStep(left) && this.isWhole(right, names))
      )
    const of = asNode(e.argument)
    return e.type === 'UnaryExpression' && e.operator === '-' && !!of && (integer(of) ?? 0) > 0
  }
}

/**
 * The declarators of a function with the body `statements` whose variables hold nothing but numbers, and whether they
 * are whole. Only of one that counts in a loop: elsewhere it is not worth the second kind of variable.
 */
export function counting(
  statements: readonly AnyNode[],
  scope: Scope,
): ReadonlyMap<AnyNode, { whole: boolean }> {
  const [first] = statements
  if (!first || !statements.some((s) => some(s, (n) => COUNTING_LOOPS.has(n.type))))
    return new Map()
  const reader = new Reader(scope)
  reader.read({ ...first, type: 'BlockStatement', body: statements }, undefined)
  // One that gets the value of another may turn out to be none only after that.
  for (let changed = true; changed; ) {
    changed = false
    for (const held of reader.held)
      for (const { value, names } of held.values) {
        if (held.number && !reader.isNumber(value, names)) {
          held.number = held.whole = false
          changed = true
        }
        if (held.whole && !reader.isWhole(value, names)) {
          held.whole = false
          changed = true
        }
      }
  }
  return new Map(
    reader.held.flatMap(({ declarator, number, whole }) =>
      declarator && number ? [[declarator, { whole }]] : [],
    ),
  )
}
