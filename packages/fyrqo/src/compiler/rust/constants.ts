/**
 * The constants and `let`s at the top level of a module. JavaScript makes them once, in order, when it loads the
 * module. So does the Rust build when a function of the module first runs: each module has a `load()`, which loads the
 * modules it imports and then makes its own values (`fyrqo::js::Module`). A value that is written out in the code
 * (`['a', 'b']`) needs no such moment, as nothing can tell when it was made: it is made when it is first read.
 */

import { isNode, unwrapTs } from '../ast.ts'
import { PortableError } from '../targets/errors.ts'
import type { Kept } from '../targets/form.ts'
import { called, made } from '../targets/made.ts'
import { madeBy, making } from './collections.ts'
import { type Binding, type EmitContext, Emitter, type Node, rustStr, Scope } from './emit.ts'
import { knownOf } from './known.ts'
import { isMoved, writtenPattern } from './matching.ts'
import type { ModuleScan } from './module.ts'
import { OWN, rustName } from './names.ts'
import { importOf } from './reexports.ts'
import { MODULES } from './rules/modules.ts'
import { dataJson } from './tables.ts'

const VALUE = 'fyrqo::Value'
/** A `let` of a module, beside the function that starts it. */
const stateName = (name: string): string => rustName(name, OWN.start)

/** A translated data initializer needs the request's locale, including through an import. */
function isLocalized(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(isLocalized)
  if (!isNode(value)) return false
  if (value.type === 'CallExpression' && isNode(value.callee) && value.callee.name === '__fq_t')
    return true
  return Object.entries(value).some(([key, child]) => key !== 'parent' && isLocalized(child))
}

/** Whether a value is written out in the code: a literal, or an array or an object of such. */
export function isData(node: Node): boolean {
  const e = unwrapTs(node)
  const elements: (Node | null)[] = e.elements ?? []
  const properties: Node[] = e.properties ?? []
  switch (e.type) {
    case 'Literal':
      return true
    case 'TemplateLiteral':
      return e.expressions.length === 0
    case 'Identifier':
      return e.name === 'undefined'
    case 'UnaryExpression':
      return /^[-+!]$/.test(e.operator) && unwrapTs(e.argument).type === 'Literal'
    case 'ArrayExpression':
      return elements.every((x) => !!x && x.type !== 'SpreadElement' && isData(x))
    case 'ObjectExpression':
      return properties.every(
        (p) =>
          p.type === 'Property' && p.kind === 'init' && !p.computed && !p.method && isData(p.value),
      )
    default:
      return false
  }
}

/** How a constant is kept. */
type Keep =
  /** A number, `true` or `null`: written where it is read. */
  | 'inline'
  /** Text, an array or an object that is written out: made once, when it is first read. */
  | 'data'
  /** Made once for each language. */
  | 'localized'
  /** Made by `load()`. */
  | 'loaded'

const HELD: Readonly<Record<Keep, Kept>> = {
  inline: 'copied',
  data: 'shared',
  localized: 'localized',
  loaded: 'shared',
}

function keep(init: Node | null | undefined): Keep {
  if (!init) return 'inline'
  if (isLocalized(init)) return 'localized'
  if (!isData(init)) return 'loaded'
  const kind = knownOf(init, new Scope())
  return kind === 'text' || kind === 'list' || kind === 'object' ? 'data' : 'inline'
}

/** What code reads a constant of a module as. */
export function constantBinding(
  scan: ModuleScan,
  name: string,
  init: Node | null | undefined,
): Binding {
  const path = `super::${scan.rust}::k_${rustName(name)}`
  const own = { get: (of: string) => scan.locals.get(of) ?? importOf(scan, of) }
  const is = init && madeBy(init, own)
  if (is) return { kind: 'collection', is, variable: `${path}()?`, shared: name }
  const written = init && writtenPattern(init, own)
  if (written) {
    // What another file does with it is not known here.
    const used = [...scan.exports.values()].includes(name) || isMoved(scan.program, name)
    const moves = used && written.flags.includes('g')
    return { kind: 'pattern', written: { ...written, name, moves } }
  }
  const kept = keep(init)
  const known =
    init && (kept === 'inline' || kept === 'data') ? knownOf(init, new Scope()) : undefined
  return {
    kind: 'value',
    at: { is: 'constant', path, kept: HELD[kept] },
    ...(known ? { known } : {}),
  }
}

/**
 * What an import names of a file the build reads, as a constant that is written out: `import photo from './photo.jpg'`
 * is the image's `ImageSource`, `import plans from './plans.json'` what the file holds, `import { free }` a field of it.
 */
export function fileConstant(
  module: { rust: string; file: string; source: string },
  spec: Node,
  file: unknown,
): { items: string[]; binding: Binding } {
  if (spec.type === 'ImportNamespaceSpecifier')
    throw new PortableError(MODULES.wholeFile(), module.file, module.source, spec.start)
  const key: string = spec.imported?.name ?? spec.imported?.value ?? 'default'
  const isObject = typeof file === 'object' && file !== null
  const value: unknown = key === 'default' ? file : isObject ? Reflect.get(file, key) : undefined
  const [fn, cell] = [`file_${rustName(spec.local.name)}`, `FILE_${rustName(spec.local.name)}`]
  const code =
    value === undefined
      ? `${VALUE}::Undefined`
      : `fyrqo::js::from_json(${rustStr(dataJson(value))})`
  return {
    items: [
      `pub static ${cell}: fyrqo::js::Constant = fyrqo::js::Constant::new();`,
      `pub fn ${fn}() -> fyrqo::Result<&'static ${VALUE}> { Ok(${cell}.data(|| ${code})) }`,
    ],
    binding: {
      kind: 'value',
      at: { is: 'constant', path: `super::${module.rust}::${fn}`, kept: 'shared' },
    },
  }
}

/** What code reads and writes a module's `let` as. */
export function stateBinding(module: string, name: string, init: Node | null | undefined): Binding {
  const path = `super::${module}::`
  const loaded = !!init && !isData(init)
  return {
    kind: 'state',
    rust: loaded ? `${path}s_${stateName(name)}()?` : `${path}S_${stateName(name)}`,
    init: `${path}s_${stateName(name)}${OWN.start.text}`,
  }
}

/** The top level of one module, as Rust items. */
export class TopLevel {
  /** What `load()` runs, in order. */
  private readonly steps: string[]

  constructor(
    private readonly ctx: EmitContext,
    private readonly scope: Scope,
    /** The modules it imports, in order. */
    imported: Iterable<string>,
  ) {
    this.steps = [...new Set(imported)].map((module) => `super::${module}::load()?;`)
  }

  private value(init: Node | null | undefined, render = false): string {
    const em = new Emitter(this.ctx, { async: false, ret: [{ kind: 'fn' }], island: false, render })
    const own = init && em.placed(init)
    if (own?.type === 'BlockStatement') {
      const fn = { params: [], body: own, expression: false, async: false, generator: false }
      const run = called(own, made(own, { type: 'ArrowFunctionExpression', ...fn }))
      return em.expr(run, this.scope.child())
    }
    return own ? em.expr(own, this.scope.child()) : `${VALUE}::Undefined`
  }

  /** `const name = init`. */
  constant(name: string, init: Node | null | undefined): string[] {
    const [fn, cell] = [`k_${rustName(name)}`, `K_${rustName(name)}`]
    const is = init && madeBy(init, this.scope)
    if (is) {
      const em = new Emitter(this.ctx, { async: false, ret: [{ kind: 'fn' }], island: false })
      this.steps.push(`${cell}.set(${making(em, init, is, this.scope.child())});`)
      return [
        `pub static ${cell}: fyrqo::js::Constant<fyrqo::js::Keyed> = fyrqo::js::Constant::new();`,
        `pub fn ${fn}() -> fyrqo::Result<&'static fyrqo::js::Keyed> { load()?; ${cell}.read(${rustStr(name)}) }`,
      ]
    }
    // Each use of a regular expression has its own.
    if (init && writtenPattern(init, this.scope)) return []
    const kept = keep(init)
    const value = this.value(init, kept === 'localized')
    const one = `pub static ${cell}: fyrqo::js::Constant = fyrqo::js::Constant::new();`
    const reads = (body: string): string =>
      `pub fn ${fn}() -> fyrqo::Result<&'static ${VALUE}> { ${body} }`
    switch (kept) {
      case 'inline':
        return [`pub fn ${fn}() -> fyrqo::Result<${VALUE}> { Ok(${value}) }`]
      case 'data':
        return [one, reads(`Ok(${cell}.data(|| ${value}))`)]
      case 'localized':
        return [
          `pub static ${cell}: fyrqo::js::Localized = fyrqo::js::Localized::new();`,
          `pub fn ${fn}(r: &fyrqo::Render) -> fyrqo::Result<${VALUE}> { ${cell}.get(r.i18n().map(|p| p.locale.as_str()), || Ok(${value})) }`,
        ]
      case 'loaded':
        this.steps.push(`${cell}.set(${value});`)
        return [one, reads(`load()?; ${cell}.read(${rustStr(name)})`)]
    }
  }

  /** `let name = init`. */
  state(name: string, init: Node | null | undefined): string[] {
    const [fn, cell] = [`s_${stateName(name)}`, `S_${stateName(name)}`]
    const value = this.value(init)
    const kept = `pub static ${cell}: fyrqo::js::State = fyrqo::js::State::new();`
    if (!init || isData(init))
      return [kept, `pub fn ${fn}${OWN.start.text}() -> ${VALUE} { ${value} }`]
    this.steps.push(`${cell}.start(${value});`)
    return [
      kept,
      `pub fn ${fn}${OWN.start.text}() -> ${VALUE} { ${VALUE}::Undefined }`,
      `pub fn ${fn}() -> fyrqo::Result<&'static fyrqo::js::State> { load()?; Ok(&${cell}) }`,
    ]
  }

  /** `load()`, for the functions the app starts with and for the modules that import this one. */
  load(): string {
    if (this.steps.length === 0)
      return '#[inline(always)] pub fn load() -> fyrqo::Result<()> { Ok(()) }'
    return `static MODULE: fyrqo::js::Module = fyrqo::js::Module::new();\n#[inline] pub fn load() -> fyrqo::Result<()> { MODULE.load(|| { ${this.steps.join('\n')} Ok(()) }) }`
  }
}
