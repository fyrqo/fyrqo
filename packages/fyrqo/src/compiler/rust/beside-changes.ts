/**
 * What code that stays JavaScript changes in place: `todos.push(todo)`. The program and the JavaScript beside it each
 * have their own copy of a constant and of an argument, and such a change is made to one of them only. Compiled code
 * changes nothing in place, so only what stays is asked.
 */
import type { AnyNode } from '../ast.ts'
import { type CodeFile, CodeNames } from '../code-files.ts'
import { Effects, FRAMEWORK } from '../effects.ts'
import { addAll, addFrom, join, NOTHING, named, PLAIN, type Value } from '../effects-value.ts'
import { moduleParts } from '../module-parts.ts'
import { FUNCTIONS, nameOf } from '../routes.ts'
import {
  fieldsOf,
  isFixedType,
  itemOf,
  type ObjectTypes,
  objectTypes,
  typeOf,
} from './form-types.ts'
import type { Decl, EmitOptions, ModuleScan } from './module.ts'

/** How deep the fields of a type are followed: `order.customer.address`. */
const DEEPEST_FIELD = 4

export class Changes {
  private readonly files = new Map<ModuleScan, CodeFile>()
  private readonly types = new Map<CodeFile, ObjectTypes>()
  private readonly effects = new Effects(new CodeNames(), (value, name, file) => {
    const type = typeOf(name)
    return type ? this.typed(value, type, file) : value
  })
  private readonly given = new Map<AnyNode, ReadonlySet<number>>()
  private shapes = 0
  private readonly pages = new Map<AnyNode, boolean>()

  constructor(private readonly resolve: EmitOptions['resolve']) {}

  /**
   * The constants that running `code` of `scan` may change, as `file` and `name` with a `\0` between them. A package that
   * is given one may change it: nobody has read its code. `handler`: its first parameter is the request's context.
   */
  constants(scan: ModuleScan, code: AnyNode, handler: boolean): ReadonlySet<string> {
    const file = this.file(scan)
    return FUNCTIONS.has(code.type)
      ? this.effects.calledWith(file, code, 'possible', handler ? [this.context(file)] : [])
      : this.effects.runWith(file, code, 'possible', new Map())
  }

  /** Those of the `locals` of a function that an expression in it may change: none for `post.text.replace(/a/, 'b')`. */
  locals(scan: ModuleScan, node: AnyNode, locals: readonly string[]): ReadonlySet<string> {
    // `$`: no name of a module's own starts like this in the keys.
    const values = new Map(locals.map((name) => [name, named(NOTHING, `$${name}`)]))
    const changed = this.effects.runWith(this.file(scan), node, 'possible', values)
    return new Set(locals.filter((name) => changed.has(`$${name}`)))
  }

  /** The parameters that running a function may change, itself or by what it gives them to. */
  parameters(scan: ModuleScan, { fn }: Decl): ReadonlySet<number> {
    if (!fn) return new Set()
    const known = this.given.get(fn)
    if (known) return known
    const params: AnyNode[] = fn.params
    const args = params.map((_, i) => named(NOTHING, String(i)))
    const changed = this.effects.calledWith(this.file(scan), fn, 'possible', args)
    const out = new Set(params.flatMap((_, i) => (changed.has(String(i)) ? [i] : [])))
    this.given.set(fn, out)
    return out
  }

  /**
   * Whether the page or layout `fn` may change something in its `data` that others read too, by the calls in it: a constant
   * of a module that its loader gives it, or `ctx.locals`.
   */
  reaches(scan: ModuleScan, fn: AnyNode): boolean {
    const known = this.pages.get(fn)
    if (known !== undefined) return known
    const loader = scan.locals.get(scan.exports.get('loader') ?? '')?.fn
    const file = this.file(scan)
    const data = loader && this.effects.givenBy(file, loader, [this.context(file)])
    const props = this.shaped(NOTHING, file, new Map(data ? [['data', data]] : []))
    const held = new Set<string>()
    if (data) addAll(data, held)
    if (data) addFrom(data, held)
    // What its stores gave the loader is the loader's.
    held.delete(FRAMEWORK)
    const changed = held.size > 0 ? this.effects.calledWith(file, fn, 'possible', [props]) : []
    const reaches = [...changed].some((thing) => held.has(thing))
    this.pages.set(fn, reaches)
    return reaches
  }

  private shaped(value: Value, file: CodeFile, properties: ReadonlyMap<string, Value>): Value {
    this.shapes -= 1
    return { ...value, shape: [...value.shape, { id: this.shapes, file, properties }] }
  }

  /** A request's `ctx`: its stores and the like take what they get as it is, and its address is text. */
  private context(file: CodeFile): Value {
    const texts = ['params', 'route', 'url'].map((name): [string, Value] => [name, PLAIN])
    const locals = named(NOTHING, `${FRAMEWORK} locals`)
    return this.shaped(named(NOTHING, FRAMEWORK), file, new Map([...texts, ['locals', locals]]))
  }

  /** A value with what its type says of it: a text can't be changed, in a field and in a list neither. */
  private typed(value: Value, type: AnyNode, file: CodeFile, depth = 0): Value {
    if (isFixedType(type)) return PLAIN
    if (depth > DEEPEST_FIELD) return value
    const types = this.types.get(file) ?? new Map()
    const item = itemOf(type)
    if (item)
      return {
        ...value,
        list: true,
        items: this.typed(value.items ?? NOTHING, item, file, depth + 1),
      }
    const name = nameOf(type.typeName) ?? ''
    if (/^(Readonly)?(Map|Set)$/.test(name) && !types.has(name)) return { ...value, list: true }
    if (name === 'RequestContext' && !types.has(name)) return join(value, this.context(file))
    const properties = new Map(
      [...fieldsOf(type, types)].map(([key, of]) => [
        key,
        this.typed(NOTHING, of, file, depth + 1),
      ]),
    )
    return properties.size === 0 ? value : this.shaped(value, file, properties)
  }

  private file(scan: ModuleScan): CodeFile {
    const known = this.files.get(scan)
    if (known) return known
    const open = (path: string): CodeFile | string => {
      const to = this.resolve(scan, path)
      return to ? this.file(to) : path
    }
    const file = { id: scan.file, parts: moduleParts(scan.program), open }
    this.files.set(scan, file)
    this.types.set(file, objectTypes(scan.program))
    return file
  }
}
