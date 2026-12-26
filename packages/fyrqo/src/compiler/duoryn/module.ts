/**
 * The functions of a TypeScript file that only calculate, as a module in Duoryn (RFC 0046). A function that Duoryn can't
 * have, or that calls one, stays JavaScript, with the reason and the place. What finds, compiles and loads the module is
 * not here.
 */

import { parseSync } from 'oxc-parser'
import { type AnyNode, asNode, asNodes, isNode, unwrapTs } from '../ast.ts'
import { type Binding, type EmitContext, Emitter, type Node, Scope } from '../rust/emit.ts'
import { functionOf } from '../rust/functions.ts'
import { askTypes, type Questions, type Types } from '../targets/checker.ts'
import { PortableError } from '../targets/errors.ts'
import type { Fn, Value } from '../targets/form.ts'
import type { Refusal } from '../targets/rule.ts'
import type { Type } from '../targets/types.ts'
import { type HelperName, helperCode } from './helpers.ts'
import { named } from './names.ts'
import {
  type Around,
  type Called,
  constantCode,
  functionCode,
  paramTypes,
  recordCode,
} from './print.ts'
import { DUORYN, shared } from './rules.ts'

/** The functions of a file in Duoryn. */
export interface DuorynModule {
  /** The text of the module, or `undefined` when no function has a Duoryn form. */
  readonly code: string | undefined
  /** The functions that others may call, by the name that the file exports them with. */
  readonly functions: ReadonlyMap<string, Called>
  /** Why the others stay JavaScript, by their name in the file. */
  readonly stays: ReadonlyMap<string, PortableError>
}

/** A function or a constant at the top of the file. */
interface Item {
  readonly name: string
  /** Where its name is, which the checker is asked about. */
  readonly at: number
  readonly node: Node
}

interface Scan {
  readonly functions: Map<string, Item>
  readonly constants: Map<string, Item>
  /** What the file exports, by the name in it. */
  readonly exports: Map<string, string>
  /** What comes from other files. */
  readonly imports: Set<string>
  /** What `fyrqo/server` gives. */
  readonly answers: Set<string>
  readonly lets: Set<string>
  /** Classes and enums, and constants made by a pattern. */
  readonly others: Set<string>
}

const FUNCTIONS = /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/

const nameOf = (v: unknown): string => {
  const node = asNode(v)
  return typeof node?.name === 'string' ? node.name : String(node?.value)
}

class Scanner implements Scan {
  readonly functions = new Map<string, Item>()
  readonly constants = new Map<string, Item>()
  readonly exports = new Map<string, string>()
  readonly imports = new Set<string>()
  readonly answers = new Set<string>()
  readonly lets = new Set<string>()
  readonly others = new Set<string>()

  statement(node: AnyNode): void {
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
        if (of.type === 'Identifier') this.exports.set(nameOf(of), 'default')
        else for (const name of this.declared(of, 'default')) this.exports.set(name, 'default')
        return
      }
      default:
        this.declared(node)
    }
  }

  private imported(node: AnyNode): void {
    const server = asNode(node.source)?.value === 'fyrqo/server'
    for (const spec of asNodes(node.specifiers)) {
      if (spec.importKind === 'type') continue
      const local = nameOf(spec.local)
      const answer = server && /^(error|notFound)$/.test(nameOf(spec.imported))
      if (answer && local === nameOf(spec.imported)) this.answers.add(local)
      else this.imports.add(local)
    }
  }

  private exported(node: AnyNode): void {
    if (node.source || node.exportKind === 'type') return
    const of = asNode(node.declaration)
    if (of) for (const name of this.declared(of)) this.exports.set(name, name)
    for (const spec of asNodes(node.specifiers))
      this.exports.set(nameOf(spec.local), nameOf(spec.exported))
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
    if (node.type === 'ClassDeclaration' || node.type === 'TSEnumDeclaration')
      this.others.add(nameOf(node.id))
    return []
  }

  private variable(node: AnyNode, kind: unknown): string[] {
    const id = asNode(node.id)
    if (id?.type !== 'Identifier') {
      each(id, (part) => {
        if (part.type === 'Identifier') this.others.add(nameOf(part))
      })
      return []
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
function each(node: unknown, visit: (node: AnyNode) => void): void {
  if (Array.isArray(node)) for (const one of node) each(one, visit)
  if (!isNode(node)) return
  visit(node)
  for (const [key, part] of Object.entries(node)) if (key !== 'parent') each(part, visit)
}

const parse = (file: string, source: string) =>
  parseSync(file, source, { lang: file.endsWith('.tsx') ? 'tsx' : 'ts' })

function scan(file: string, source: string): Scanner {
  const scanner = new Scanner()
  const { program, errors } = parse(file, source)
  const wrong = errors.find(({ severity }) => severity === 'Error')
  if (wrong)
    throw new PortableError(DUORYN.syntax(wrong.message), file, source, wrong.labels[0]?.start ?? 0)
  for (const node of program.body) if (isNode(node)) scanner.statement(node)
  return scanner
}

/** What the checker has to say before the functions of the file can be written. */
export function questionsOf(file: string, source: string): Questions {
  const { functions, constants } = scan(file, source)
  const names = new Set<number>()
  for (const { at, node } of [...functions.values(), ...constants.values()]) {
    names.add(at)
    each(node, (part) => {
      if (part.type === 'Identifier') names.add(part.start)
    })
  }
  return { source, names: [...names], functions: [...functions.values()].map(({ at }) => at) }
}

/** A function of the file, as it is before anyone knows whether what it calls has a Duoryn form. */
interface Known {
  readonly fn: Fn
  readonly params: readonly Type[]
  readonly gives: Type
  /** The functions that it calls. */
  readonly calls: ReadonlySet<string>
  throws: boolean
}

/** Whether the form has a statement or a value of this kind. */
function has(form: unknown, op: string): boolean {
  if (typeof form !== 'object' || form === null) return false
  if ('op' in form && form.op === op) return true
  return Object.values(form).some((part) => has(part, op))
}

const isConst = (type: unknown): boolean => {
  const name = asNode(type)?.typeName
  return nameOf(name) === 'const'
}

class Writer {
  private readonly known = new Map<string, Known>()
  private readonly values = new Map<string, { value: Value; type: Type }>()
  readonly stays = new Map<string, PortableError>()

  constructor(
    private readonly file: string,
    private readonly source: string,
    private readonly scan: Scan,
    private readonly types: Types,
  ) {
    const { functions, constants } = scan
    for (const item of functions.values())
      this.attempt(item.name, () => this.known.set(item.name, this.walk(item)))
    for (const item of constants.values())
      this.attempt(item.name, () => this.values.set(item.name, this.constant(item)))
    // A function throws when it calls one that does.
    for (let more = true; more; ) {
      more = false
      for (const known of this.known.values()) {
        if (known.throws || ![...known.calls].some((to) => this.known.get(to)?.throws)) continue
        known.throws = true
        more = true
      }
    }
  }

  private refuse(refusal: Refusal, at: number): never {
    throw new PortableError(refusal, this.file, this.source, at)
  }

  /** Notes why `name` stays JavaScript when `run` finds a reason. */
  private attempt(name: string, run: () => void): boolean {
    try {
      run()
      return true
    } catch (error) {
      if (!(error instanceof PortableError)) throw error
      this.stays.set(name, error)
      return false
    }
  }

  /** Runs `walk`, whose rules are those of all targets, and says what they mean for this one. */
  private walked<T>(walk: () => T): T {
    try {
      return walk()
    } catch (error) {
      if (!(error instanceof PortableError)) throw error
      const at = error.start
      const name = /^[\w$]+/.exec(this.source.slice(at))?.[0] ?? ''
      if (this.scan.imports.has(name)) return this.refuse(DUORYN.imported(name), at)
      return this.refuse(shared({ rule: error.rule, text: error.reason }), at)
    }
  }

  private context(): EmitContext {
    return {
      file: this.file,
      source: this.source,
      uses: new Set(),
      readStates: [],
      written: true,
    }
  }

  private scope(): Scope {
    const scope = new Scope()
    const { functions, constants, imports, answers, lets, others } = this.scan
    const bind = (names: Iterable<string>, binding: (name: string) => Binding): void => {
      for (const name of names) scope.set(name, binding(name))
    }
    bind(imports, (name) => ({ kind: 'npm', source: name }))
    bind(answers, (name) => ({ kind: 'builtin', name }))
    bind(others, (name) => ({ kind: 'stays', name }))
    bind(lets, (name) => ({ kind: 'state', rust: name, init: name }))
    bind(constants.keys(), (name) => ({
      kind: 'value',
      at: { is: 'constant', path: name, kept: 'copied' },
    }))
    for (const { name, node } of functions.values()) {
      const params: unknown[] = Array.isArray(node.params) ? node.params : []
      scope.set(name, { kind: 'fn', path: name, async: node.async === true, params: params.length })
    }
    return scope
  }

  /** What no function and no constant can have, whatever it does. */
  private check(node: Node): void {
    each(node, (part) => {
      const assertion = part.type === 'TSAsExpression' && !isConst(part.typeAnnotation)
      if (!assertion && !/^TS(NonNullExpression|TypeAssertion)$/.test(part.type)) return
      const inner = asNode(part.expression)
      const text = this.source.slice(inner?.end ?? part.start, part.end).trim()
      this.refuse(DUORYN.assertion(text), part.start)
    })
    const quiet = /@ts-(ignore|expect-error)\b/.exec(this.source.slice(node.start, node.end))
    if (quiet) this.refuse(DUORYN.silenced(quiet[0]), node.start + quiet.index)
    const whole = this.source.indexOf('@ts-nocheck')
    if (whole >= 0) this.refuse(DUORYN.silenced('@ts-nocheck'), whole)
    const wrong = this.types.errors.find((e) => e.start >= node.start && e.start < node.end)
    if (wrong) this.refuse(DUORYN.typeError(wrong.text), wrong.start)
  }

  private walk({ name, at, node }: Item): Known {
    if (node.async === true || node.generator === true)
      this.refuse(DUORYN.asyncFunction(), node.start)
    if (at === node.start) this.refuse(DUORYN.unnamed(), at)
    const signature = this.types.signature(at)
    if (node.typeParameters || signature?.generic) this.refuse(DUORYN.generic(), at)
    this.check(node)
    if (!signature) return this.refuse(DUORYN.type('a function with several forms'), at)
    const ctx = this.context()
    const fn = this.walked(() => functionOf(ctx, this.scope(), node, name, false, undefined))
    if (fn.params.length > 16) this.refuse(DUORYN.manyParams(), at)
    const params = paramTypes(fn, signature.params)
    return { fn, params, gives: signature.gives, calls: ctx.uses, throws: has(fn, 'throw') }
  }

  private constant({ at, node }: Item): { value: Value; type: Type } {
    this.check(node)
    const type = this.types.at(at) ?? this.refuse(DUORYN.unfinished(), at)
    const value = this.walked(() =>
      new Emitter(this.context(), { async: false, ret: [{ kind: 'own' }], island: false }).value(
        node,
        this.scope(),
      ),
    )
    return { value, type }
  }

  /** The module, once nothing in it calls what stays JavaScript. */
  write(): Pick<DuorynModule, 'code' | 'functions'> {
    for (;;) {
      const module = this.tried()
      if (module) return module
    }
  }

  /** `undefined` when one more function turned out to stay JavaScript. */
  private tried(): Pick<DuorynModule, 'code' | 'functions'> | undefined {
    const { exports, functions: all } = this.scan
    const taken = new Set<string>()
    const functions = new Map<string, Called>()
    const held = new Map<string, string>()
    const written = new Set<string>()
    const helpers = new Set<HelperName>()
    const around: Around = {
      types: this.types,
      taken,
      helpers,
      records: [],
      refuse: (refusal, at) => this.refuse(refusal, at),
      called: (to, at) => {
        const known = this.known.get(to)
        if (!known || this.stays.has(to)) return this.refuse(DUORYN.staysJavaScript(to), at)
        let called = functions.get(to)
        if (!called) {
          const { params, gives, throws } = known
          called = { name: named('f_', to, taken), params, gives, throws }
          functions.set(to, called)
        }
        return called
      },
      constant: (path, at) => {
        const known = this.values.get(path)
        if (!known || this.stays.has(path)) return this.refuse(DUORYN.staysJavaScript(path), at)
        const name = held.get(path) ?? named('c_', path, taken)
        held.set(path, name)
        return { code: name, type: known.type }
      },
    }
    const roots = [...all.keys()].filter((name) => exports.has(name) && !this.stays.has(name))
    for (const name of roots) around.called(name, 0)
    const code: string[] = []
    let whole = true
    // What a function calls and reads joins these while they are written.
    for (const [name, called] of functions) {
      const known = this.known.get(name)
      if (!known) continue
      const ok = this.attempt(name, () =>
        code.push(functionCode(around, known.fn, called, !exports.has(name))),
      )
      whole = this.constants(around, held, written, code) && ok && whole
    }
    if (!whole) return undefined
    const parts = [...recordCode(around), ...helperCode(helpers), ...code]
    return {
      code: functions.size === 0 ? undefined : `${parts.join('\n\n')}\n`,
      functions: new Map(roots.flatMap((name) => this.entry(name, functions))),
    }
  }

  private entry(name: string, functions: ReadonlyMap<string, Called>): [string, Called][] {
    const called = functions.get(name)
    return called ? [[this.scan.exports.get(name) ?? name, called]] : []
  }

  /** Writes the constants that were read since the last time. */
  private constants(
    around: Around,
    held: ReadonlyMap<string, string>,
    written: Set<string>,
    code: string[],
  ): boolean {
    let whole = true
    for (const [path, name] of held) {
      const known = this.values.get(path)
      const at = this.scan.constants.get(path)?.at
      if (!known || at === undefined || written.has(name)) continue
      written.add(name)
      const ok = this.attempt(path, () =>
        code.push(constantCode(around, name, known.value, known.type, at)),
      )
      whole &&= ok
    }
    return whole
  }
}

/** The module of a file whose types are known. */
export function writeDuoryn(file: string, source: string, types: Types): DuorynModule {
  const writer = new Writer(file, source, scan(file, source), types)
  const module = writer.write()
  return { ...module, stays: writer.stays }
}

/** The modules of the app at `root` made of its `files`, which are given by their absolute path with their text. */
export async function duorynModules(
  root: string,
  files: ReadonlyMap<string, string>,
): Promise<ReadonlyMap<string, DuorynModule>> {
  const questions = new Map([...files].map(([file, source]) => [file, questionsOf(file, source)]))
  const types = await askTypes(root, questions)
  return new Map(
    [...files].flatMap(([file, source]) => {
      const known = types.get(file)
      return known ? [[file, writeDuoryn(file, source, known)]] : []
    }),
  )
}
