/**
 * What running a piece of a module changes: `labels` for `labels.set('de', 'Preis')`, and for `setup(labels)`,
 * `LANGUAGES.forEach((l) => add(labels, l))` or `const done = fill(labels)` when that is what they do. The code is
 * followed as it runs: through constants, objects, lists and callbacks, and into the functions and classes of the app,
 * in other files too.
 *
 * A package's code is not read. A call of it whose result nobody takes is there for what it does: it may change what it
 * is called on and what it is given. One whose result is used (`const kind = picklist(KINDS)`) changes nothing here.
 */
import { type AnyNode, asNode, asNodes, unwrapTs } from './ast.ts'
import {
  type CodeFile,
  type CodeNames,
  hasState,
  type Site,
  thingsOf,
  written,
} from './code-files.ts'
import {
  addAll,
  addFrom,
  type Certainty,
  type Code,
  given,
  givenBack,
  hold,
  holding,
  inside,
  join,
  listing,
  type Names,
  NONE,
  NOTHING,
  named,
  PLAIN,
  type Run,
  type Scope,
  type Value,
} from './effects-value.ts'
import { propertyName } from './env.ts'
import { callOf, codeIn, type ModulePart, usedNames, variable } from './module-parts.ts'
import { FUNCTIONS, nameOf, scopeNames } from './routes.ts'

/** What changes for all code there is, whatever it uses: `Array.prototype.last = …`. */
export const EVERYWHERE = 'prototype'
/** What `import('./setup.ts')` as a statement changes: whatever that module sets up. */
export const IMPORTED = 'import'
/** What a check changes, `if (!secret) throw …`: whether the rest runs at all. */
export const STOP = 'throw'

/** How the names of Fyrqo's own values start: `ctx`, `json`. */
export const FRAMEWORK = '\0fyrqo'

const words = (text: string): Names => new Set(text.split(' '))
/** Methods that change the list, map or set they are called on. */
const CHANGING = words(
  'push pop shift unshift splice sort reverse fill copyWithin set add delete clear',
)
/** Functions of `Object` and `Reflect` that change their first argument. */
export const WRITING = words(
  'assign defineProperty defineProperties setPrototypeOf set deleteProperty',
)
/** Those that only end changes: a change where nobody takes the object they give back. */
const CLOSING = words('freeze seal preventExtensions')
/** Methods that give a list of its own. */
export const COPYING = words(
  'map flatMap filter slice concat flat toSorted toReversed toSpliced with keys values entries',
)
/** Methods that only read. They call what they are given, and that is followed. */
export const READING = words(
  'forEach some every find findIndex findLast findLastIndex reduce reduceRight includes indexOf at get has join then catch finally toString',
)
/** Methods of a text, a number, a date and a pattern: they give a new value. An object of a package may have others. */
const OF_PLAIN = words(
  'charAt charCodeAt codePointAt endsWith localeCompare match matchAll normalize padEnd padStart repeat replace replaceAll search split startsWith substring substr toLowerCase toUpperCase toLocaleLowerCase toLocaleUpperCase trim trimEnd trimStart ' +
    'toFixed toPrecision toLocaleString toLocaleDateString toLocaleTimeString toISOString toJSON valueOf ' +
    'getTime getFullYear getMonth getDate getDay getHours getMinutes getSeconds getMilliseconds getTimezoneOffset ' +
    'getUTCFullYear getUTCMonth getUTCDate getUTCDay getUTCHours getUTCMinutes getUTCSeconds getUTCMilliseconds test exec format formatToParts',
)
const CLASS = /^Class(Expression|Declaration)$/
/** How far calls are followed: in all, and one inside the other. The rest may change all that it reaches. */
const MOST_CALLS = 2000
const DEEPEST_CALL = 40

/** Where a piece of code runs. */
interface Place {
  file: CodeFile
  scope: Scope | undefined
  self: Value
  /** What the function was called on, or is held by. */
  owner: Value
  home?: Code | undefined
  run: Run
}

/** A call as it is made. */
interface Call {
  /** The method's name; empty for a function. */
  method: string
  /** What it is called on. */
  receiver: Value
  /** The function. */
  target: Value
  args: readonly Value[]
  /** The standard object or function it starts at: `Object`, `console`, `setTimeout`. */
  standard: string | undefined
}

/** Whether a value comes from a package, by the names of what it is and is made of. */
const ofPackage = ({ is, from }: Value): boolean =>
  [...is, ...from].some((thing) => thing.startsWith('\0'))
/** Whether no name leads to a value, or it is a function: what a method of a text is given. */
const isUnnamed = ({ is, from, items, runs }: Value): boolean =>
  runs.length > 0 || (is.size === 0 && from.size === 0 && (!items || isUnnamed(items)))
const members = (node: AnyNode): AnyNode[] => asNodes(asNode(node.body)?.body)
const newRun = (how: Certainty, unused = false): Run => ({
  how,
  changed: new Set(),
  unused,
  gives: undefined,
})
/** A place outside any function. `run`: none when only the value matters. */
const outer = (file: CodeFile, scope?: Scope, run = newRun('certain')): Place => ({
  file,
  scope,
  self: NOTHING,
  owner: NOTHING,
  run,
})
const isPlain = (value: Value): boolean => value.is.size === 0 && value.items === PLAIN

/** For the code of one file: what it does to the values of others is not known to the next. */
export class Effects {
  private readonly things = new Map<string, Value>()
  private readonly scopes = new Map<AnyNode, readonly string[]>()
  private readonly methods = new Map<AnyNode, { scope: Scope | undefined; value: Value }>()
  private readonly calls = new Map<string, { changed: Names; gives: Value }>()
  private readonly numbers = new Map<string, number>()
  private readonly running = new Set<AnyNode>()
  private codes = 0
  /** How many calls may still be followed. */
  private left = MOST_CALLS
  private without: readonly AnyNode[] = []

  constructor(
    private readonly names: CodeNames,
    /**
     * What the type of a declared name tells of its value. With it, the question is which data changes, and a method of
     * a text changes none. Without it, the question is whether code may be left out, and types say nothing.
     */
    private readonly typed?: (value: Value, name: AnyNode, file: CodeFile) => Value,
  ) {}

  /**
   * What running `part` of `file` may change, where the rest of the file or another file can see it. `unused`: nobody
   * takes the value of the declaration, so it is there for what it does. `without`: code in it that does not count.
   */
  changedBy(
    file: CodeFile,
    part: ModulePart,
    how: Certainty,
    unused = part.kind === 'statement',
    without: readonly AnyNode[] = [],
  ): Names {
    const { node } = part
    this.without = without
    if (part.kind === 'import' || asNodes(node.specifiers).length > 0) return NONE
    const at = outer(file, undefined, newRun(how))
    if (node.type !== 'VariableDeclarator') this.evaluate(node, at)
    else if (asNode(node.init)) this.declare(node, at, unused)
    return thingsOf(file, at.run.changed)
  }

  /** What a call of the function `fn` of `file` with `args` may change: keys of `CodeNames`, and names in `args`. */
  calledWith(file: CodeFile, fn: AnyNode, how: Certainty, args: readonly Value[]): Names {
    const run = newRun(how)
    for (const code of this.fn(fn, outer(file)).runs)
      this.enter(code, args, NOTHING, NOTHING, newRun(how), run)
    return run.changed
  }

  /** What a call of `fn` gives. */
  givenBy(file: CodeFile, fn: AnyNode, args: readonly Value[]): Value {
    const run = newRun('possible')
    return this.fn(fn, outer(file))
      .runs.map((code) => this.enter(code, args, NOTHING, NOTHING, newRun('possible'), run))
      .reduce(join, NOTHING)
  }

  /** What an expression inside of a function may change. `locals`: the names of that function. */
  runWith(file: CodeFile, node: AnyNode, how: Certainty, locals: Map<string, Value>): Names {
    const run = newRun(how)
    this.evaluate(node, outer(file, { values: locals, up: undefined, run }, run))
    return run.changed
  }

  /** What loading a module may change outside it. */
  loading(file: CodeFile): Names {
    const own = new Set(file.parts.flatMap((p) => p.names))
    const changed = file.parts.flatMap((p) => [...this.changedBy(file, p, 'likely')])
    return new Set(changed.filter((thing) => !own.has(thing)))
  }

  /** The value of a top-level name, of any file. */
  private thing(site: Site): Value {
    const known = this.things.get(site.key)
    if (known) return known
    const value: Value = { ...NOTHING }
    this.things.set(site.key, value)
    const made = this.make(site)
    // The same object for code that led back here meanwhile.
    if (made !== PLAIN) return Object.assign(value, made)
    this.things.set(site.key, PLAIN)
    return PLAIN
  }

  private make({ key, name, file, part, pack }: Site): Value {
    if (pack && !hasState(pack)) return { ...NOTHING, follows: name === 'effect' }
    // `Math`, `console`: handing one on changes nothing about it.
    if (!pack && !file) return (name in globalThis ? given : named)(NOTHING, key)
    if (!file) return named(NOTHING, key)
    if (!part) return { ...NOTHING, shape: [this.code(file)] }
    const { node } = part
    const at = outer(file)
    if (node.type === 'TSEnumDeclaration') return PLAIN
    // Nor about a function or a class.
    if (FUNCTIONS.has(node.type)) return given(this.fn(node, at), key)
    if (CLASS.test(node.type)) return given(this.classValue(node, at), key)
    if (part.kind === 'export') return this.evaluate(asNode(node.declaration) ?? node, at)
    if (node.type !== 'VariableDeclarator') return named(NOTHING, key)
    const value = this.declare(node, at).get(name) ?? NOTHING
    const init = unwrapTs(asNode(node.init) ?? node)
    if (value === PLAIN) return PLAIN
    return (FUNCTIONS.has(init.type) || CLASS.test(init.type) ? given : named)(value, key)
  }

  /** Runs a declarator at the top of a file: the value of each of its names. */
  private declare(node: AnyNode, at: Place, unused = false): Map<string, Value> {
    const init = asNode(node.init)
    const scope: Scope = { values: new Map(), up: undefined, run: at.run }
    this.give(node.id, init ? this.evaluate(init, at, unused) : NOTHING, { ...at, scope }, true)
    return scope.values
  }

  private code(file: CodeFile, more: Partial<Code> = {}): Code {
    return { id: ++this.codes, file, ...more }
  }

  private fn(node: AnyNode, { file, scope, self, home }: Place): Value {
    return { ...NOTHING, runs: [this.code(file, { node, scope, self, home })] }
  }

  /** A class. What it does when it is declared happens here: its decorators and its static part. */
  private classValue(node: AnyNode, at: Place): Value {
    const code = this.code(at.file, { node, scope: at.scope })
    const home = { ...at, home: code }
    for (const m of [node, ...members(node)]) {
      for (const d of asNodes(m.decorators)) this.evaluate(asNode(d.expression) ?? d, home, true)
      const value = m.type === 'StaticBlock' ? m : m.static === true ? asNode(m.value) : undefined
      if (value) this.evaluate(value, home)
    }
    const base = asNode(node.superClass)
    if (base) this.evaluate(base, at)
    return { ...NOTHING, runs: [code], shape: [code] }
  }

  /** The value of a name where it is used. */
  private read(name: string, at: Place): Value {
    let s = at.scope
    while (s && !s.values.has(name)) s = s.up
    const value = s?.values.get(name)
    if (!s || !value)
      return name === 'undefined' ? NOTHING : this.thing(this.names.site(at.file, name))
    const { is, from } = at.owner
    return s.run.over ? join(value, givenBack({ ...NOTHING, is, from })) : value
  }

  /** Runs an expression or a statement. `unused`: nobody takes its value. */
  private evaluate(node: AnyNode, at: Place, unused = false): Value {
    const of = (child: unknown, free = false): Value => {
      const inner = asNode(child)
      return inner ? this.evaluate(inner, at, free) : NOTHING
    }
    if (this.without.includes(node)) return NOTHING
    switch (node.type) {
      case 'Identifier':
        return this.read(nameOf(node) ?? '', at)
      case 'ThisExpression':
        return at.self
      case 'Super':
        return this.base(at)
      case 'Literal':
        // `null` is written for an object that comes later.
        return node.raw === 'null' ? NOTHING : PLAIN
      case 'TemplateLiteral':
      case 'BinaryExpression':
        for (const child of codeIn(node)) of(child)
        return PLAIN
      case 'MemberExpression':
        return this.member(node, at, unused)
      case 'CallExpression':
      case 'NewExpression':
      case 'TaggedTemplateExpression':
        return this.invoke(node, at, unused)
      case 'ImportExpression': {
        const path = asNode(node.source)?.value
        if (typeof path !== 'string') return of(node.source)
        return this.thing(this.names.exported(at.file.open(path), '*'))
      }
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        return this.fn(node, at)
      case 'FunctionDeclaration':
        return NOTHING
      case 'ClassExpression':
      case 'ClassDeclaration': {
        const value = this.classValue(node, at)
        if (node.type === 'ClassDeclaration') this.give(node.id, value, at, true)
        return value
      }
      case 'AssignmentExpression': {
        const value = of(node.right)
        this.give(node.left, value, at)
        return value
      }
      case 'UpdateExpression':
        this.give(node.argument, PLAIN, at)
        return PLAIN
      case 'UnaryExpression':
        if (node.operator === 'delete') this.give(node.argument, NOTHING, at)
        else of(node.argument, unused)
        return PLAIN
      case 'AwaitExpression':
        return of(node.argument, unused)
      case 'ChainExpression':
        return of(node.expression, unused)
      case 'SpreadElement':
        return inside(of(node.argument))
      case 'ConditionalExpression':
        of(node.test)
        return join(of(node.consequent, unused), of(node.alternate, unused))
      case 'LogicalExpression':
        return join(of(node.left), of(node.right, unused))
      case 'SequenceExpression': {
        const all = asNodes(node.expressions)
        return all.map((e, i) => of(e, unused || i < all.length - 1)).at(-1) ?? NOTHING
      }
      case 'ArrayExpression':
        return listing(asNodes(node.elements).map((e) => of(e, unused)))
      case 'ObjectExpression':
        return this.object(node, at, unused)
      case 'ExpressionStatement': {
        const made = asNode(node.expression)
        const awaited = made?.type === 'AwaitExpression' ? asNode(made.argument) : made
        // Like `import './setup.ts'`: for all that the module does.
        if (awaited?.type === 'ImportExpression') at.run.changed.add(IMPORTED)
        of(made, true)
        return NOTHING
      }
      case 'ThrowStatement':
        at.run.changed.add(STOP)
        return of(node.argument)
      case 'ReturnStatement':
      case 'YieldExpression': {
        const value = of(node.argument, at.run.unused)
        at.run.gives = at.run.gives ? join(at.run.gives, value) : value
        return NOTHING
      }
      case 'VariableDeclaration':
        for (const d of asNodes(node.declarations)) this.give(d.id, of(d.init), at, true)
        return NOTHING
      default: {
        const inner = unwrapTs(node)
        if (inner === node) return this.statement(node, at)
        const value = this.evaluate(inner, at, unused)
        // `['a', 'b'] as const`: for good.
        const fixed = nameOf(asNode(node.typeAnnotation)?.typeName) === 'const'
        return fixed && isPlain(value) ? PLAIN : value
      }
    }
  }

  /** An object as it is written. */
  private object(node: AnyNode, at: Place, unused: boolean): Value {
    const properties = new Map<string, Value>()
    const shape = [this.code(at.file, { properties })]
    const values = asNodes(node.properties).map((p) => {
      const value = this.evaluate(asNode(p.value ?? p.argument) ?? p, at, unused)
      if (p.type !== 'Property') {
        shape.push(...value.shape)
        return inside(value)
      }
      if (p.computed === true) this.evaluate(asNode(p.key) ?? p, at)
      else properties.set(written(p.key) ?? '', value)
      return value
    })
    const value = holding(values)
    // Only texts in it: nothing that a name or a call could lead to.
    return value.items === PLAIN || !value.items ? value : { ...value, shape }
  }

  /** Runs what is no expression: a block, a loop, a condition, with the names it binds. */
  private statement(node: AnyNode, at: Place): Value {
    const names = this.scopes.get(node) ?? scopeNames(node)
    this.scopes.set(node, names)
    const values = new Map(names.map((name) => [name, NOTHING]))
    const scope: Scope = { values, up: at.scope, run: at.run }
    const here = names.length > 0 ? { ...at, scope } : at
    for (const s of asNodes(node.body))
      if (s.type === 'FunctionDeclaration') values.set(nameOf(s.id) ?? '', this.fn(s, here))
    const each = node.type === 'ForOfStatement' ? asNode(node.left) : undefined
    const list = each && asNode(node.right)
    if (list) {
      const declared = asNodes(each.declarations)[0]
      const item = inside(this.evaluate(list, at))
      this.give(declared ? declared.id : each, item, here, declared !== undefined)
    }
    for (const child of codeIn(node))
      if (!list || (child !== each && child !== list)) this.evaluate(child, here)
    return NOTHING
  }

  /** Gives a name, a property or a pattern of them its value. `own`: a declaration of the scope. */
  private give(target: unknown, given: Value, at: Place, own = false): void {
    const node = asNode(target)
    const t = node && unwrapTs(node)
    if (!t) return
    const value = own && t.typeAnnotation && this.typed ? this.typed(given, t, at.file) : given
    const name = nameOf(t)
    if (name && own) at.scope?.values.set(name, value === NOTHING ? { ...NOTHING } : value)
    else if (name) this.rebind(name, value, at)
    else if (t.type === 'MemberExpression') this.write(t, value, at)
    else if (t.type === 'AssignmentPattern') {
      const right = asNode(t.right)
      this.give(t.left, right ? join(value, this.evaluate(right, at)) : value, at, own)
    } else if (t.type === 'RestElement') this.give(t.argument, value, at, own)
    else if (t.type === 'TSParameterProperty') {
      this.give(t.parameter, value, at, own)
      hold(at.self, value)
    }
    for (const e of asNodes(t.elements)) this.give(e, inside(value), at, own)
    for (const p of asNodes(t.properties))
      if (p.type === 'RestElement') this.give(p, value, at, own)
      else this.give(p.value, this.part(value, p.computed ? undefined : written(p.key)), at, own)
  }

  /** `name = value` for a name that is declared elsewhere. */
  private rebind(name: string, value: Value, at: Place): void {
    let s = at.scope
    while (s && !s.values.has(name)) s = s.up
    if (!s) at.run.changed.add(this.names.site(at.file, name).key)
    else if (s.run.over) this.change(at.owner, at.run)
    s?.values.set(name, join(s.values.get(name) ?? NOTHING, value))
  }

  /** `object.key = value`. */
  private write(node: AnyNode, value: Value, at: Place): void {
    const env = variable(node)
    if (env) {
      at.run.changed.add(env)
      return
    }
    if (node.computed === true) this.evaluate(asNode(node.property) ?? node, at)
    let root = unwrapTs(asNode(node.object) ?? node)
    this.change(this.evaluate(root, at), at.run)
    while (root.type === 'MemberExpression') root = unwrapTs(asNode(root.object) ?? root)
    hold(this.evaluate(root, at), value)
  }

  private change({ is, from }: Value, run: Run): void {
    for (const thing of is) run.changed.add(thing)
    for (const thing of from) run.changed.add(thing)
  }

  /** The value of `object.key`. */
  private member(node: AnyNode, at: Place, unused: boolean): Value {
    const env = variable(node)
    if (env) return named(NOTHING, env)
    const object = asNode(node.object) ?? node
    const value = this.evaluate(object, at, unused)
    const known =
      propertyName(node) ?? (node.computed === true ? undefined : written(node.property))
    if (node.computed === true) this.evaluate(asNode(node.property) ?? object, at)
    return known === EVERYWHERE && this.standard(object, at)
      ? named(NOTHING, EVERYWHERE)
      : this.part(value, known)
  }

  /** The property `name` of a value; any of them without a name. */
  private part(value: Value, name: string | undefined): Value {
    if (name === 'length' || name === 'size') return PLAIN
    const own = name === undefined ? undefined : this.property(value, name)
    if (own === PLAIN || (own && value.shape.some((c) => !c.node && !c.properties))) return own
    if (!own) return inside(value)
    return { ...join(inside(value), own), ...(own.list ? { list: true } : {}) }
  }

  /** The property `name` where the code shows it: in the object, the class or its base, the exports of a file. */
  private property(value: Value, name: string): Value | undefined {
    for (const code of value.shape) {
      const { node, file, scope, properties } = code
      if (!node && !properties) return this.thing(this.names.exported(file, name))
      const at = { ...outer(file, scope), home: code }
      const member = node && members(node).find((m) => !m.computed && written(m.key) === name)
      const init = asNode(member?.value)
      const found = init
        ? this.method(init, at)
        : (properties?.get(name) ?? (node && this.property(this.base(at), name)))
      if (found) return found
    }
    return undefined
  }

  /** A method or a field of a class, the same value each time. */
  private method(node: AnyNode, at: Place): Value {
    const known = this.methods.get(node)
    if (known && known.scope === at.scope) return known.value
    const value = this.evaluate(node, at)
    this.methods.set(node, { scope: at.scope, value })
    return value
  }

  /** The base class of the class whose code runs. */
  private base({ home, run }: Place): Value {
    const node = asNode(home?.node?.superClass)
    return home && node ? this.evaluate(node, outer(home.file, home.scope, run)) : NOTHING
  }

  /** The standard object or function an expression starts at, if it does: `Object.keys`, `console.log`. */
  private standard(node: AnyNode, at: Place): string | undefined {
    let root = unwrapTs(node)
    while (root.type === 'MemberExpression') root = unwrapTs(asNode(root.object) ?? root)
    const name = nameOf(root)
    if (!name || name === 'globalThis' || name === 'self' || !(name in globalThis)) return undefined
    for (let s = at.scope; s; s = s.up) if (s.values.has(name)) return undefined
    return this.names.site(at.file, name).key === name ? name : undefined
  }

  /** Runs a call: into the app's own function, or past one that is not read. */
  private invoke(node: AnyNode, at: Place, unused: boolean): Value {
    const made = callOf(node)
    if (!made) return NOTHING
    // `add.call(list, 1)` is `list.add(1)`.
    const through = asNode(made.callee.object)
    const borrowed = through && /^(call|apply)$/.test(propertyName(made.callee) ?? '')
    const callee = borrowed ? unwrapTs(through) : made.callee
    const object = callee.type === 'MemberExpression' ? asNode(callee.object) : undefined
    const method = object ? (propertyName(callee) ?? written(callee.property) ?? '') : ''
    // The calls before it in a chain are there for the same reason.
    const from = object ? this.evaluate(object, at, unused) : NOTHING
    const target = object
      ? (this.property(from, method) ?? NOTHING)
      : this.evaluate(callee, at, unused)
    const standard = this.standard(object ?? callee, at)
    const all = made.args.map((a) => this.evaluate(a, at, unused && standard === 'Promise'))
    // A tag gets the texts first.
    if (node.type === 'TaggedTemplateExpression') all.unshift(PLAIN)
    const [receiver = NOTHING, ...args] = borrowed ? all : [from, ...all]
    const call: Call = { method, receiver, target, args, standard }
    const { run } = at
    if (target.runs.length === 0) return this.outside(call, at, unused)
    if (this.left <= 0 || this.running.size > DEEPEST_CALL) {
      const reached = this.touch(call)
      for (const code of [target, ...args].flatMap((v) => v.runs)) this.reads(code, reached, true)
      for (const thing of reached) run.changed.add(thing)
      return { ...NOTHING, from: reached }
    }
    if (run.how !== 'certain') this.callbacks(call, at, unused, [])
    const isNew = node.type === 'NewExpression'
    const self = callee.type === 'Super' ? at.self : isNew ? undefined : receiver
    const owner = object ? receiver : target
    return target.runs
      .map((code) => this.enter(code, args, self, owner, newRun(run.how, unused), run))
      .reduce(join)
  }

  /** What a call that is not read may change: what it is called on and given, and the state of its package. */
  private touch({ receiver, target, args }: Call): Set<string> {
    const out = new Set(receiver.from)
    for (const value of [receiver, target, ...args]) addAll(value, out)
    return out
  }

  /** Runs a call of code that is not read. */
  private outside(call: Call, at: Place, unused: boolean): Value {
    const { method, receiver, target, args, standard } = call
    const { run } = at
    const [first = NOTHING, second = NOTHING] = args
    if (standard === 'process' && method === 'exit') run.changed.add(STOP)
    const ofObject = /^(Object|Reflect)$/.test(standard ?? '')
    const closes = ofObject && CLOSING.has(method)
    if (CHANGING.has(method)) this.change(receiver, run)
    if (ofObject && (WRITING.has(method) || (closes && unused))) this.change(first, run)
    const plain =
      this.typed !== undefined &&
      OF_PLAIN.has(method) &&
      !ofPackage(receiver) &&
      args.every(isUnnamed)
    const list = plain || CHANGING.has(method) || COPYING.has(method) || READING.has(method)
    if (CHANGING.has(method) && receiver.list && this.typed)
      for (const value of args) hold(receiver, value)
    // What a function of Fyrqo gives back is all it does: an adapter, a plugin.
    const known = this.typed ? [...target.is, ...receiver.is] : [...target.is]
    const ours = known.some((thing) => thing.startsWith(FRAMEWORK))
    const may = unused ? run.how !== 'certain' : run.how === 'possible' && !ours
    const acts = !standard && !list && may
    if (acts) for (const thing of this.touch(call)) run.changed.add(thing)
    // An item that `todos.find(…)` gave is one of `todos` still.
    if (acts && this.typed) for (const value of args) addFrom(value, run.changed)
    // `cache.set('a', post)`: only a list, a map or a set is known to leave what it is given as it is.
    if (this.typed && list && !plain && !standard && !ours && run.how === 'possible')
      if (!receiver.list && receiver !== PLAIN)
        for (const value of args) {
          addAll(value, run.changed)
          addFrom(value, run.changed)
        }
    // It may call them again later, when something they read has changed.
    if (acts || target.follows)
      for (const code of args.flatMap((v) => v.runs)) this.reads(code, run.changed)

    // What a promise gives is written as the promise: `await` changes nothing about it.
    const item =
      method === 'then' ? receiver : join(inside(receiver), inside(args.reduce(join, NOTHING)))
    const fold = method.startsWith('reduce')
    // Whether another function calls what it is given now, or ever, is not certain.
    const calls = run.how !== 'certain' || list || standard || target.follows
    const gives = calls
      ? this.callbacks(call, at, unused, fold ? [second, item] : [item, item, receiver])
      : undefined
    if (closes || (ofObject && WRITING.has(method)))
      return method === 'freeze' && isPlain(first) ? PLAIN : first
    if (standard === 'Promise') return first
    if (/^(Object|Array|Map|Set|Reflect|Iterator)$/.test(standard ?? ''))
      return listing([standard === 'Object' && method === 'keys' ? PLAIN : item])
    if (standard || method === '') return NOTHING
    if (plain) return PLAIN
    if (CHANGING.has(method)) return receiver
    if (/^(map|flatMap)$/.test(method) && gives) return listing([gives])
    if (COPYING.has(method)) return listing([inside(receiver)])
    if (fold) return gives ? join(gives, second) : second
    return givenBack(join(receiver, inside(receiver)))
  }

  /** Runs the functions a call is given: what they give back. */
  private callbacks(call: Call, at: Place, unused: boolean, values: readonly Value[]) {
    const { args, method, receiver, standard } = call
    // `[utc, timezone].forEach(dayjs.extend)`: what a list's method is given is a function.
    if (!standard && READING.has(method) && unused)
      for (const target of args)
        if (target.runs.length === 0 && (target.is.size > 0 || target.from.has('Object')))
          this.outside({ method: '', receiver: NOTHING, target, args: values, standard }, at, true)
    return args
      .flatMap((v) => v.runs)
      .map((code) =>
        this.enter(code, values, NOTHING, receiver, newRun(at.run.how, unused), at.run),
      )
      .reduce<Value | undefined>((all, value) => (all ? join(all, value) : value), undefined)
  }

  /** What a function reads that can change, and what the app's functions it uses read. `all`: their methods too. */
  private reads(code: Code, out: Set<string>, all = false, seen = new Set<unknown>()): void {
    const { node, file, scope, properties } = code
    const what = node ?? properties ?? file
    if (seen.has(what)) return
    seen.add(what)
    // As many looks as calls. After that it may be anything.
    if (all && --this.left < -MOST_CALLS) {
      out.add(EVERYWHERE)
      return
    }
    const names = node ? [...usedNames(node)] : file.parts.flatMap((p) => p.names)
    const values = properties?.values() ?? names.map((n) => this.read(n, outer(file, scope)))
    for (const value of values) {
      addAll(value, out)
      for (const next of all ? [...value.runs, ...value.shape] : value.runs)
        this.reads(next, out, all, seen)
    }
  }

  /** A value in short, to know the same call again. */
  private text({ is, from, items, runs, shape }: Value, depth = 0): string {
    const list = (names: Names): string => [...names].map((n) => this.number(n)).join()
    const codes = (all: readonly Code[]): string => all.map((c) => c.id).join()
    const inner = !items
      ? ''
      : items === PLAIN
        ? '-'
        : depth < 4
          ? this.text(items, depth + 1)
          : '…'
    return `${list(is)}|${list(from)}|${codes(runs)}|${codes(shape)}(${inner})`
  }

  private number(thing: string): number {
    const known = this.numbers.get(thing) ?? this.numbers.size
    if (known === this.numbers.size) this.numbers.set(thing, known)
    return known
  }

  /** Runs a function or a class of the app; its changes are those of `by` too. Without `self` it makes a new object. */
  private enter(
    code: Code,
    args: readonly Value[],
    self: Value | undefined,
    owner: Value,
    run: Run,
    by: Run,
  ): Value {
    const { node } = code
    if (!node || this.running.has(node)) return NOTHING
    const values = [self ?? NOTHING, owner, ...args].map((v) => this.text(v)).join(' ')
    const key = `${code.id} ${run.how} ${run.unused} ${self === undefined} ${values}`
    let done = this.calls.get(key)
    if (!done) {
      this.left--
      this.running.add(node)
      const made: Value = self ?? {
        ...NOTHING,
        ...(CLASS.test(node.type) ? { shape: [code] } : {}),
      }
      const gives = this.execute(code, node, args, {
        ...outer(code.file, code.scope, run),
        self: made,
        owner,
      })
      this.running.delete(node)
      done = { changed: run.changed, gives: self ? gives : made }
      this.calls.set(key, done)
    }
    for (const thing of done.changed) by.changed.add(thing)
    return done.gives
  }

  private execute(code: Code, node: AnyNode, args: readonly Value[], place: Place): Value {
    if (CLASS.test(node.type)) return this.construct(code, node, args, place)
    const { run } = place
    const values = new Map<string, Value>()
    const own = node.type === 'FunctionExpression' ? nameOf(node.id) : undefined
    if (own) values.set(own, { ...NOTHING, runs: [code] })
    const around = node.type === 'ArrowFunctionExpression' ? code.self : undefined
    const at: Place = {
      ...place,
      scope: { values, up: code.scope, run },
      self: around && around !== NOTHING ? around : place.self,
      home: code.home,
    }
    asNodes(node.params).forEach((p, i) => {
      const value = p.type === 'RestElement' ? holding(args.slice(i)) : (args[i] ?? NOTHING)
      this.give(p, value, at, true)
    })
    const body = asNode(node.body)
    const value = body && this.evaluate(body, at, run.unused)
    run.over = true
    return (body?.type === 'BlockStatement' ? run.gives : value) ?? NOTHING
  }

  /** Makes an object of a class: its base, its fields, its constructor. */
  private construct(home: Code, node: AnyNode, args: readonly Value[], place: Place): Value {
    const at: Place = { ...place, owner: place.self, home }
    const { self, run } = at
    const start = asNode(members(node).find((m) => m.kind === 'constructor')?.value)
    if (!start)
      for (const base of this.base(at).runs)
        this.enter(base, args, self, self, newRun(run.how), run)
    for (const m of members(node)) {
      const field = m.type === 'PropertyDefinition' && !m.static ? asNode(m.value) : undefined
      if (field) hold(self, this.evaluate(field, at))
    }
    if (start) this.execute(this.code(home.file, { scope: home.scope, home }), start, args, at)
    return self
  }
}
