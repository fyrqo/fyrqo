/**
 * The constants and `let`s at the top level of a module. JavaScript makes them once, in order, when it loads the
 * module. So does the Rust build when a function of the module first runs: each module has a `load()`, which loads the
 * modules it imports and then makes its own values (`fyrqo::js::Module`). A value that is written out in the code
 * (`['a', 'b']`) needs no such moment, as nothing can tell when it was made: it is made when it is first read.
 */
import { isNode, unwrapTs } from '../ast.ts'
import { type Binding, type EmitContext, Emitter, type Node, rustStr, Scope } from './emit.ts'
import { PortableError } from './errors.ts'
import { knownOf } from './known.ts'
import { dataJson } from './tables.ts'

const VALUE = 'fyrqo::Value'
const safe = (name: string): string => name.replace(/\$/g, '_d')

/** A translated data initializer needs the request's locale, including through an import. */
function isLocalized(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(isLocalized)
  if (!isNode(value)) return false
  if (value.type === 'CallExpression' && isNode(value.callee) && value.callee.name === '__fq_t')
    return true
  return Object.entries(value).some(([key, child]) => key !== 'parent' && isLocalized(child))
}

/** Whether a value is written out in the code: a literal, or an array or an object of such. */
function isData(node: Node): boolean {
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

function keep(init: Node | null | undefined): Keep {
  if (!init) return 'inline'
  if (isLocalized(init)) return 'localized'
  if (!isData(init)) return 'loaded'
  const kind = knownOf(init, new Scope())
  return kind === 'text' || kind === 'list' || kind === 'object' ? 'data' : 'inline'
}

/** What code reads a constant of the module `module` as. */
export function constantBinding(
  module: string,
  name: string,
  init: Node | null | undefined,
): Binding {
  const path = `super::${module}::k_${safe(name)}`
  const kept = keep(init)
  if (kept === 'localized') return { kind: 'value', rust: `${path}(&r)?`, localized: true }
  const known = init && kept !== 'loaded' ? knownOf(init, new Scope()) : undefined
  return {
    kind: 'value',
    rust: `${path}()?`,
    ...(kept === 'inline' ? {} : { shared: true }),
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
    throw new PortableError(
      "`import * as` of a file is not portable. Import its value: `import data from './data.json'`.",
      module.file,
      module.source,
      spec.start,
    )
  const key: string = spec.imported?.name ?? spec.imported?.value ?? 'default'
  const isObject = typeof file === 'object' && file !== null
  const value: unknown = key === 'default' ? file : isObject ? Reflect.get(file, key) : undefined
  const [fn, cell] = [`file_${safe(spec.local.name)}`, `FILE_${safe(spec.local.name)}`]
  const code =
    value === undefined
      ? `${VALUE}::Undefined`
      : `fyrqo::js::from_json(${rustStr(dataJson(value))})`
  return {
    items: [
      `pub static ${cell}: fyrqo::js::Constant = fyrqo::js::Constant::new();`,
      `pub fn ${fn}() -> fyrqo::Result<&'static ${VALUE}> { Ok(${cell}.data(|| ${code})) }`,
    ],
    binding: { kind: 'value', rust: `super::${module.rust}::${fn}()?`, shared: true },
  }
}

/** What code reads and writes a module's `let` as. */
export function stateBinding(module: string, name: string, init: Node | null | undefined): Binding {
  const path = `super::${module}::`
  const loaded = !!init && !isData(init)
  return {
    kind: 'state',
    rust: loaded ? `${path}s_${safe(name)}()?` : `${path}S_${safe(name)}`,
    init: `${path}s_${safe(name)}_init`,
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
    return init ? em.expr(init, this.scope.child()) : `${VALUE}::Undefined`
  }

  /** `const name = init`. */
  constant(name: string, init: Node | null | undefined): string[] {
    const [fn, cell] = [`k_${safe(name)}`, `K_${safe(name)}`]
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
    const [fn, cell] = [`s_${safe(name)}`, `S_${safe(name)}`]
    const value = this.value(init)
    const kept = `pub static ${cell}: fyrqo::js::State = fyrqo::js::State::new();`
    if (!init || isData(init)) return [kept, `pub fn ${fn}_init() -> ${VALUE} { ${value} }`]
    this.steps.push(`${cell}.start(${value});`)
    return [
      kept,
      `pub fn ${fn}_init() -> ${VALUE} { ${VALUE}::Undefined }`,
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
