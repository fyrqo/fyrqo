/** What stands at the top of a TypeScript file: its functions and constants, and what it takes from other files. */

import { type Program, parseSync } from 'oxc-parser'
import {
  type AnyNode,
  asNode,
  asNodes,
  isNode,
  isSafeClaim,
  patternType,
  unwrapTs,
} from '../ast.ts'
import { findIslands, nameDefault, ownName } from '../islands.ts'
import type { Node } from '../rust/emit.ts'
import { callsGiven } from '../rust/promises.ts'
import type { Questions } from '../targets/checker.ts'
import { respellClasses } from '../targets/classes.ts'
import { comparedInPlace, comparisonsOf } from '../targets/comparisons.ts'
import { respellEnums } from '../targets/enum-objects.ts'
import { PortableError } from '../targets/errors.ts'
import { respellObjects } from '../targets/objects.ts'
import { readInPlace } from '../targets/read-in-place.ts'
import { respellInput } from './checked-input.ts'
import { givesAnswers, respellLoader } from './early-answers.ts'
import { respellNames } from './file-names.ts'
import { respellGroups } from './found-groups.ts'
import { respellExports } from './handed-on.ts'
import { respell } from './respell.ts'
import { DUORYN } from './rules.ts'
import { respellWholeFiles } from './whole-files.ts'

/** A function or a constant at the top of the file. */
export interface Item {
  readonly name: string
  /** Where its name is, which the checker is asked about. */
  readonly at: number
  readonly node: Node
}

/** What a file takes from another one: the name `imported` of `source`, or all of it. */
export interface Taken {
  readonly source: string
  /** `undefined`: `import * as all`, `export * from`. */
  readonly imported: string | undefined
  /** Where the name in this file stands, when it has one. */
  readonly at?: number | undefined
}

export interface Scan {
  /** The syntax of the whole file. */
  readonly program: Program
  readonly functions: Map<string, Item>
  readonly constants: Map<string, Item>
  /** The names in the file of what it exports, by the name outside. */
  readonly exports: Map<string, string>
  /** What comes from other files, by the name in this one. */
  readonly imports: Map<string, Taken>
  /** What it exports of other files, by the name outside. */
  readonly passed: Map<string, Taken>
  /** The files that it exports all of. */
  readonly all: string[]
  /** What `fyrqo/server` gives. */
  readonly answers: Set<string>
  readonly lets: Set<string>
  readonly classes: Map<string, Item>
  /** Classes and enums, constants made by a pattern, and a default export that is no function. */
  readonly others: Set<string>
  /**
   * The components that a browser brings to life, each with the name that its code there has. An imported hook of the app
   * that does so has no form anyway.
   */
  readonly islands: ReadonlyMap<string, string>
}

const FUNCTIONS = /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/

export const nameOf = (v: unknown): string => {
  const node = asNode(v)
  return typeof node?.name === 'string' ? node.name : String(node?.value)
}

class Scanner implements Scan {
  readonly functions = new Map<string, Item>()
  constructor(
    readonly program: Program,
    readonly islands: ReadonlyMap<string, string>,
  ) {
    for (const node of program.body) if (isNode(node)) this.statement(node)
  }

  readonly constants = new Map<string, Item>()
  readonly exports = new Map<string, string>()
  readonly imports = new Map<string, Taken>()
  readonly passed = new Map<string, Taken>()
  readonly all: string[] = []
  readonly answers = new Set<string>()
  readonly lets = new Set<string>()
  readonly others = new Set<string>()
  readonly classes = new Map<string, Item>()

  private statement(node: AnyNode): void {
    switch (node.type) {
      case 'ImportDeclaration':
        if (node.importKind !== 'type') this.imported(node)
        return
      case 'ExportNamedDeclaration':
        this.exported(node)
        return
      case 'ExportDefaultDeclaration': {
        const of = asNode(node.declaration)
        if (!of) return
        if (of.type === 'Identifier') this.exports.set('default', nameOf(of))
        else {
          const [name = 'default'] = this.declared(of, 'default')
          if (!this.functions.has(name)) this.others.add(name)
          this.exports.set('default', name)
        }
        return
      }
      case 'ExportAllDeclaration':
        if (node.exportKind !== 'type') this.everything(node)
        return
      default:
        this.declared(node)
    }
  }

  private imported(node: AnyNode): void {
    const source = String(asNode(node.source)?.value)
    for (const spec of asNodes(node.specifiers)) {
      if (spec.importKind === 'type') continue
      const local = nameOf(spec.local)
      const imported =
        spec.type === 'ImportNamespaceSpecifier'
          ? undefined
          : spec.type === 'ImportDefaultSpecifier'
            ? 'default'
            : nameOf(spec.imported)
      const answer = source === 'fyrqo/server' && /^(error|notFound|redirect)$/.test(imported ?? '')
      if (answer && local === imported) this.answers.add(local)
      else this.imports.set(local, { source, imported, at: asNode(spec.local)?.start })
    }
  }

  private exported(node: AnyNode): void {
    if (node.exportKind === 'type') return
    const from = asNode(node.source)
    const of = asNode(node.declaration)
    if (of) for (const name of this.declared(of)) this.exports.set(name, name)
    for (const spec of asNodes(node.specifiers)) {
      if (spec.exportKind === 'type') continue
      const [local, name] = [nameOf(spec.local), nameOf(spec.exported)]
      if (from) this.passed.set(name, { source: String(from.value), imported: local })
      else this.exports.set(name, local)
    }
  }

  private everything(node: AnyNode): void {
    const source = String(asNode(node.source)?.value)
    const as = asNode(node.exported)
    if (as) this.passed.set(nameOf(as), { source, imported: undefined })
    else this.all.push(source)
  }

  /** Notes what a declaration makes, and gives the names. `or`: the name of a function without one. */
  private declared(node: AnyNode, or?: string): string[] {
    if (node.declare === true) return []
    if (FUNCTIONS.test(node.type)) {
      const id = asNode(node.id)
      const name = id ? nameOf(id) : or
      if (name === undefined) return []
      this.functions.set(name, { name, at: id?.start ?? node.start, node })
      return [name]
    }
    if (node.type === 'VariableDeclaration')
      return asNodes(node.declarations).flatMap((d) => this.variable(d, node.kind))
    if (node.type !== 'ClassDeclaration' && node.type !== 'TSEnumDeclaration') return []
    const name = node.id ? nameOf(node.id) : (or ?? '')
    this.others.add(name)
    if (node.type === 'ClassDeclaration') this.classes.set(name, { name, at: node.start, node })
    return [name]
  }

  private variable(node: AnyNode, kind: unknown): string[] {
    const id = asNode(node.id)
    if (id?.type !== 'Identifier') {
      const names: string[] = []
      each(id, (part) => {
        if (part.type === 'Identifier') names.push(nameOf(part))
      })
      for (const one of names) this.others.add(one)
      return names
    }
    const name = nameOf(id)
    const init = asNode(node.init)
    if (kind !== 'const' || !init) {
      this.lets.add(name)
      return [name]
    }
    const value = unwrapTs(init)
    const isFunction = FUNCTIONS.test(value.type)
    const to = isFunction ? this.functions : this.constants
    to.set(name, { name, at: id.start, node: isFunction ? value : init })
    return [name]
  }
}

/** Calls `visit` for each node in `node`. */
export function each(node: unknown, visit: (node: AnyNode) => void): void {
  if (Array.isArray(node)) for (const one of node) each(one, visit)
  if (!isNode(node)) return
  visit(node)
  for (const [key, part] of Object.entries(node)) if (key !== 'parent') each(part, visit)
}

/** The syntax of a file, and what stands at the top of it. */
export function scan(file: string, source: string): Scan {
  const lang = /\.[cm]?ts$/.test(file) ? 'ts' : file.endsWith('.tsx') ? 'tsx' : 'jsx'
  const { program, errors } = parseSync(file, source, { lang })
  const wrong = errors.find(({ severity }) => severity === 'Error')
  if (wrong)
    throw new PortableError(DUORYN.syntax(wrong.message), file, source, wrong.labels[0]?.start ?? 0)
  const islands = new Map(lang === 'ts' ? [] : islandsIn(program, file, source, lang))
  if (isNode(program)) {
    const comparisons = comparisonsOf(program)
    for (const one of asNodes(program.body)) {
      const known = comparisons(one)
      if (known) comparedInPlace(one, known, true)
    }
    respellEnums(program)
    readInPlace(program)
    respellWholeFiles(program)
    respellClasses(program)
    respellObjects(program)
  }
  respell(program)
  if (isNode(program)) {
    respellExports(file, program)
    respellLoader(file, program)
    respellInput(program)
    respellGroups(program)
    respellNames(program)
  }
  return new Scanner(program, islands)
}

/** The islands of a file by their names here, where one without a name is `default`. */
function islandsIn(
  program: Program,
  file: string,
  source: string,
  lang: 'tsx' | 'jsx',
): (readonly [string, string])[] {
  // The builds of the pages give it a name first.
  const named = nameDefault(program, source)
  const of = named === source ? program : parseSync(file, named, { lang }).program
  return findIslands(of, named, { file }).sites.map(({ name }) => [ownName(name), name] as const)
}

/** `export default () => …` and `export default function () {}`: only a default may go without a name. */
export const isUnnamed = ({ name, at, node }: Item): boolean =>
  name === 'default' && at === node.start

/** Where the calls begin that `Promise.all()` waits for: in its list, or in the function that `map` calls. */
function waitedIn(part: Node): number[] {
  const callee = part.type === 'CallExpression' ? unwrapTs(part.callee) : undefined
  if (callee?.type !== 'MemberExpression' || callee.property.name !== 'all') return []
  if (callee.object.type !== 'Identifier' || callee.object.name !== 'Promise') return []
  const of = asNode(part.arguments[0])
  const list: Node | undefined = of && unwrapTs(of)
  const all: (Node | null)[] =
    list?.type === 'ArrayExpression' ? list.elements : [list?.arguments?.[0]?.body]
  return all.flatMap((one) => (one ? [unwrapTs(one).start] : []))
}

/** Where the calls end whose promise a function hands on: `return DB.get(id)`. */
const handedOn = (part: AnyNode): number[] => {
  const given = part.type === 'ReturnStatement' ? part.argument : part.expression && part.body
  const calls = given ? callsGiven(given) : []
  return calls.flatMap(({ callee, end }) =>
    asNode(callee)?.type === 'MemberExpression' ? [end - 1] : [],
  )
}

/** What the checker has to say before the functions of the file can be written. */
export function questionsOf(
  source: string,
  { functions, constants, classes, imports }: Scan,
  more: readonly number[] = [],
): Questions {
  const names = new Set(more)
  const calls: { at: number; name: number }[] = []
  const claims: number[] = []
  const waits: number[] = []
  const members = [...more]
  const keys: { at: number; name: number }[] = []
  for (const { at } of imports.values()) if (at !== undefined) names.add(at)
  for (const { at, node } of [...functions.values(), ...constants.values(), ...classes.values()]) {
    if (!classes.has(nameOf(node.id)) || node.type !== 'ClassDeclaration') names.add(at)
    each(node, (part) => {
      // One that `respell.ts` made is nowhere in the file.
      if (part.type === 'Identifier' && part.start >= 0) names.add(part.start)
      const property = part.type === 'MemberExpression' && !part.computed && asNode(part.property)
      if (property && property.start >= 0) members.push(property.start)
      const key =
        part.type === 'MemberExpression' && part.computed ? asNode(part.property) : undefined
      const name = key?.type === 'MemberExpression' ? asNode(key.property) : key
      if (key && name?.type === 'Identifier' && name.start >= 0)
        keys.push({ at: key.start, name: name.start })
      // A name in the place of a pattern: TypeScript has a type for the pattern, and none for its key.
      if (part.type === 'Identifier' && part.ofPattern) waits.push(part.start)
      // `<Icon />` and `<props.icon />`: the component may be a value, of which more is known there.
      if (part.type === 'JSXOpeningElement')
        each(part.name, (tag) => {
          if (tag.type === 'JSXIdentifier') names.add(tag.start)
        })
      // What a call gives that has no name to ask for.
      if (part.type === 'AwaitExpression') waits.push(part.start)
      waits.push(...waitedIn(part), ...handedOn(part))
      const type = part.type === 'TSAsExpression' ? asNode(part.typeAnnotation) : undefined
      if (type && !isSafeClaim(part)) claims.push(type.start)
      const says = part.type === 'VariableDeclarator' ? patternType(part) : undefined
      if (says) claims.push(says.start)
      const callee = asNode(part.type === 'JSXOpeningElement' ? part.name : part.callee)
      const isCall = part.type === 'JSXOpeningElement' || part.type === 'CallExpression'
      // What Fyrqo and packages have is never compiled.
      const called = isCall && callee && nameOf(callee)
      if (!called || !(functions.has(called) || imports.has(called))) return
      if (!imports.get(called)?.source.startsWith('fyrqo'))
        calls.push({ at: part.start, name: callee.start })
    })
  }
  const all = [...functions.values()]
  return {
    source,
    names: [...names],
    functions: all.filter((item) => !isUnnamed(item)).map(({ at }) => at),
    answering: all.filter(({ node }) => givesAnswers(node)).map(({ at }) => at),
    unnamed: all.find(isUnnamed)?.at,
    calls,
    claims,
    waits,
    members,
    keys,
  }
}

/** The names at the top of a file that it does not import. */
export const topNames = ({ functions, constants, lets, others }: Scan): string[] => [
  ...functions.keys(),
  ...constants.keys(),
  ...lets,
  ...others,
]
