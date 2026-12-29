import { type Program, parseSync } from 'oxc-parser'
import { type AnyNode, isNode } from './ast.ts'
import { SourceEdits } from './edits.ts'

/** How a module's reads of environment variables are compiled (RFC 0015). */
export interface EnvOptions {
  /** Variables whose name starts with this are public: `import.meta.env.<name>` is inlined. */
  publicPrefix: string
  /** The public variables set at build time. One that is not here is inlined as `undefined`. */
  values: Readonly<Record<string, string>>
  /**
   * The stage, where no bundler defines the build's own reads (`builtInEnv`): the Rust translator's
   * sources. They are then inlined here, with the values the bundle of that stage has.
   */
  dev?: boolean
  /** The form of the app that is built (`import.meta.env.FORM`), where `dev` is set. */
  form?: string | undefined
}

/** One `import.meta.env.NAME` or `process.env.NAME` in a module. */
export interface EnvRead {
  object: 'import.meta.env' | 'process.env'
  name: string
  start: number
  end: number
}

/**
 * The reads Fyrqo's own build defines in every module, server and browser, and their source text for a
 * stage: the `define` of both bundles, and what the Rust translator's sources get in their place.
 */
export function builtInEnv(dev: boolean, form?: string): Record<string, string> {
  return {
    'import.meta.env.DEV': String(dev),
    'import.meta.env.FORM': form === undefined ? 'undefined' : JSON.stringify(form),
    'process.env.NODE_ENV': JSON.stringify(dev ? 'development' : 'production'),
  }
}

/**
 * What a bundle for the browser defines besides: the reactive core and the stores leave out what only a server needs.
 * Never in a server bundle, also not in one whose target is `browser` (a Worker).
 */
export const BROWSER_DEFINE = { __FYRQO_BROWSER__: 'true' } as const

/** A cheap test that spares most modules a parse: could `source` read an environment variable? */
export const mayReadEnv = (source: string): boolean =>
  /\b(?:meta|process)\s*(?:\?\.|\.)\s*env\b/.test(source)

type Node = AnyNode

const identifier = (v: unknown, name: string): boolean =>
  isNode(v) && v.type === 'Identifier' && v.name === name

/** `import.meta.env` or `process.env`, when `node` is one of them. */
function envObject(node: unknown): EnvRead['object'] | undefined {
  if (!isNode(node) || node.type !== 'MemberExpression' || node.computed === true) return undefined
  if (!identifier(node.property, 'env')) return undefined
  const object = node.object
  if (identifier(object, 'process')) return 'process.env'
  if (
    isNode(object) &&
    object.type === 'MetaProperty' &&
    identifier(object.meta, 'import') &&
    identifier(object.property, 'meta')
  )
    return 'import.meta.env'
  return undefined
}

/** The property a member expression names: `x.NAME` or `x['NAME']`. */
export function propertyName(node: Node): string | undefined {
  const property = node.property
  if (!isNode(property)) return undefined
  if (node.computed !== true)
    return property.type === 'Identifier' && typeof property.name === 'string'
      ? property.name
      : undefined
  return property.type === 'Literal' && typeof property.value === 'string'
    ? property.value
    : undefined
}

/** The read that `node` is: `import.meta.env.NAME` or `process.env['NAME']`. */
export function envRead(node: AnyNode): EnvRead | undefined {
  if (node.type !== 'MemberExpression') return undefined
  const object = envObject(node.object)
  const name = object ? propertyName(node) : undefined
  return object && name !== undefined
    ? { object, name, start: node.start, end: node.end }
    : undefined
}

/** The code of what the build puts in the place of a read, or `undefined` for a variable that the server has. */
export function builtInto(read: EnvRead, options: EnvOptions): string | undefined {
  const { object, name } = read
  if (object === 'import.meta.env' && name.startsWith(options.publicPrefix)) {
    const value = Object.hasOwn(options.values, name) ? options.values[name] : undefined
    return value === undefined ? 'undefined' : JSON.stringify(value)
  }
  if (options.dev === undefined) return undefined
  const own = builtInEnv(options.dev, options.form)
  return Object.hasOwn(own, `${object}.${name}`) ? own[`${object}.${name}`] : undefined
}

function collect(value: unknown, out: EnvRead[]): void {
  if (Array.isArray(value)) {
    for (const item of value) collect(item, out)
    return
  }
  if (!isNode(value)) return
  const read = envRead(value)
  if (read) {
    out.push(read)
    return
  }
  for (const key in value) if (key !== 'type') collect(value[key], out)
}

/** Every `import.meta.env.NAME` and `process.env.NAME` (or `['NAME']`) in a module, in source order. */
export function envReads(program: Program): EnvRead[] {
  const out: EnvRead[] = []
  collect(program.body, out)
  return out
}

/**
 * Inlines the public variables a module reads (`import.meta.env.<prefix>NAME` becomes its value at build time,
 * or `undefined`), in server and browser code alike, so both render the same HTML. `serverOnly` lists the other
 * reads: variables that exist on the server only, which browser code cannot have.
 */
export function inlineEnv(
  source: string,
  program: Program,
  options: EnvOptions,
): { code: string; serverOnly: string[] } {
  const s = new SourceEdits(source)
  const serverOnly = new Set<string>()
  // The values of this stage either way: which reads are the build's own does not depend on it.
  const builtIn = builtInEnv(options.dev ?? false, options.form)
  let changed = false
  for (const read of envReads(program)) {
    const text = `${read.object}.${read.name}`
    const put = builtInto(read, options)
    if (put !== undefined) {
      s.overwrite(read.start, read.end, put)
      changed = true
    } else if (!Object.hasOwn(builtIn, text)) serverOnly.add(text)
  }
  return { code: changed ? s.toString() : source, serverOnly: [...serverOnly] }
}

/** `inlineEnv` for a module's text (`.ts` or `.tsx`), parsed only when it may read a variable. */
export function inlineEnvSource(
  file: string,
  source: string,
  options: EnvOptions,
): { code: string; serverOnly: string[] } {
  if (!mayReadEnv(source)) return { code: source, serverOnly: [] }
  const { program } = parseSync(file, source, { lang: /\.[jt]sx$/.test(file) ? 'tsx' : 'ts' })
  return inlineEnv(source, program, options)
}
