/**
 * The Rust halves of plugins (RFC 0031 §1). `fyrqo::Plugin` gives every hook a default that does nothing, so cargo has
 * nothing to say about a hook that only the TypeScript half has. The build compares the two instead: it reads the
 * `#[fyrqo::plugin]` functions of the app's crates, and which hooks the `impl fyrqo::Plugin` of their types has.
 */
import { EXPORT_WRAPPER_PREFIX } from '#config/defaults'
import type { Plugin } from '#server'

/** The hooks of `definePlugin()` that the server runs, and the method of `fyrqo::Plugin` that is each one in Rust. */
export const RUST_HOOKS: Readonly<
  Record<Exclude<keyof Plugin, 'name' | 'rules' | 'build' | 'validate' | 'rust' | '~types'>, string>
> = {
  derive: 'derive',
  before: 'before',
  after: 'after',
  routes: 'routes',
  onStart: 'on_start',
  onStop: 'on_stop',
}

/** A plugin that the Rust server can't run as the TypeScript server does. */
export class RustHalfError extends Error {}

/** A `#[fyrqo::plugin]` function. */
export interface RustHalf {
  /** The path of the maker the attribute adds: `my_crate::__fyrqo_export_tenant`. The generated app calls it. */
  maker: string
  /** The methods its type's `impl fyrqo::Plugin` has. None when the source doesn't show them: another crate, a macro. */
  methods?: readonly string[]
}

/** What one file has of the plugins' Rust halves. */
export interface RustHalfSource {
  /** `types`: the one its function gives, or every name in its code when that says only `impl fyrqo::Plugin`. */
  makers: { maker: string; types: readonly string[] }[]
  impls: { type: string; methods: readonly string[] | undefined }[]
}

/** Where the block comment at `start` ends: one may hold others. */
function commentEnd(source: string, start: number): number {
  const mark = /\/\*|\*\//g
  mark.lastIndex = start
  let depth = 0
  for (let m = mark.exec(source); m; m = mark.exec(source)) {
    depth += m[0] === '/*' ? 1 : -1
    if (depth === 0) return mark.lastIndex
  }
  return source.length
}

/** Rust code without comments and without what its texts hold: a brace or a word in one is no code. */
function bare(source: string): string {
  const other =
    /\/\*|\/\/[^\n]*|\b[bc]?r(#*)"[\s\S]*?"\1|"(?:\\[\s\S]|[^"\\])*"|'(?:\\.[^'\n]*|[^\\'\n])'/g
  let code = ''
  let at = 0
  for (let m = other.exec(source); m; m = other.exec(source)) {
    code += `${source.slice(at, m.index)} `
    if (m[0] === '/*') other.lastIndex = commentEnd(source, m.index)
    at = other.lastIndex
  }
  // The braces of `Buffer<{ SIZE }>` open no block.
  return (code + source.slice(at)).replace(/([<,]\s*)\{[^{}]*\}(?=\s*[,>])/g, '$1_')
}

/** The block that opens just before `at`, with the blocks inside it left empty. */
function block(code: string, at: number): string {
  let out = ''
  for (let i = at, depth = 1; i < code.length && depth > 0; i++) {
    const c = code[i]
    if (c === '}') depth--
    if (depth === 1) out += c
    if (c === '{') depth++
  }
  return out
}

/** The path of Fyrqo's trait, by its own name or one of this crate. `tower::Plugin` is another trait. */
const OURS = /^(?:(?:::)?fyrqo::|(?:plugin|crate|self|super)::|$)/
/** An attribute that may be a macro, which can add methods. */
const MACRO = /#\[\s*(?!(?:cfg|allow|expect|warn|deny|forbid|doc|rustfmt)\b)/

/** The methods of an `impl`. None when it holds more than functions: a macro or a `#[cfg]` decides on them. */
function methodsOf(body: string): string[] | undefined {
  const names: string[] = []
  const plain = /(?:#\[\s*(?!cfg)[^\]]*\]\s*)*\bfn\s+(\w+)[^{]*\{\s*\}/g
  const rest = body.replace(plain, (_, name: string) => {
    names.push(name)
    return ''
  })
  return rest.trim() ? undefined : names
}

/** Reads one file. `path`: the path of an item of its module, from the crate's name. */
export function readRustHalves(source: string, path: (name: string) => string): RustHalfSource {
  const code = bare(source)
  const makers = code.matchAll(
    /#\[\s*fyrqo\s*::\s*plugin\s*\]\s*(?:#\[[^\]]*\]\s*)*pub\s+fn\s+(\w+)([^{;]*)\{/g,
  )
  const impls = code.matchAll(
    /\bimpl\b[^{;]*?((?:(?:\w+\s*)?::\s*)*)\bPlugin\s+for\s+(?:\w+\s*::\s*)*(\w+)[^{;]*\{/g,
  )
  return {
    makers: Array.from(makers, (m) => {
      const [all, name = '', signature = ''] = m
      const gives =
        signature
          .replace(/\bwhere\b[\s\S]*/, '')
          .split('->')
          .at(-1) ?? ''
      // `-> tenant::Tenant<Store>`: the last name of the path.
      const type = /^\s*(?:\w+\s*::\s*)*(\w+)/.exec(gives)?.[1] ?? ''
      const hidden = type === 'impl' || /<\s*dyn\b/.test(gives)
      return {
        maker: path(`${EXPORT_WRAPPER_PREFIX}${name}`),
        types: hidden ? (block(code, m.index + all.length).match(/\w+/g) ?? []) : [type],
      }
    }),
    impls: Array.from(impls).flatMap((m) => {
      const [all, trait = '', type = ''] = m
      if (!OURS.test(trait.replace(/\s/g, ''))) return []
      const start = Math.max(...['{', '}', ';'].map((c) => code.lastIndexOf(c, m.index)))
      const made = MACRO.test(code.slice(start + 1, m.index))
      return [{ type, methods: made ? undefined : methodsOf(block(code, m.index + all.length)) }]
    }),
  }
}

/** The Rust halves of a crate, each with the methods of its type: the one of that name in its file, or in the crate. */
export function rustHalves(files: readonly RustHalfSource[]): RustHalf[] {
  const impls = files.flatMap((f) => f.impls)
  return files.flatMap((f) =>
    f.makers.map(({ maker, types }) => {
      const of = (all: RustHalfSource['impls']) => all.filter((i) => types.includes(i.type))
      const near = of(f.impls)
      const found = near.length > 0 ? near : of(impls)
      const methods = found.length === 1 ? found[0]?.methods : undefined
      return { maker, ...(methods && { methods }) }
    }),
  )
}

const list = (names: readonly string[]): string => names.map((name) => `\`${name}\``).join(', ')

/**
 * Compares the hooks of a plugin's two halves. The Rust server runs nothing for one that only the TypeScript half has:
 * an error when it can refuse a request, a warning otherwise.
 */
export function checkRustHalf(
  plugin: Plugin,
  path: string,
  { methods }: RustHalf,
  warn: (message: string) => void,
): void {
  const hooks = Object.entries(RUST_HOOKS).filter(
    ([hook]) => Reflect.get(plugin, hook) !== undefined,
  )
  if (hooks.length === 0) return
  const of = `plugin ${plugin.name}: its Rust half \`${path}\``
  if (!methods) {
    warn(
      `${of} has no \`impl fyrqo::Plugin\` that the build can read. Check that it has every hook of the TypeScript half: ${list(hooks.map(([, method]) => method))}`,
    )
    return
  }
  const missing = hooks.map(([, method]) => method).filter((method) => !methods.includes(method))
  const stop = (method: string, why: string): never => {
    throw new RustHalfError(
      `[fyrqo] ${of} has no \`${method}\`, so ${why}. Write \`fn ${method}\` in its \`impl fyrqo::Plugin\`: https://www.fyrqo.com/docs/plugins#rust`,
    )
  }
  if (missing.includes('before'))
    stop('before', 'the Rust server would let through what the TypeScript half refuses')
  // A rule reaches a plugin in these two only.
  if (plugin.rules && missing.includes('after') && !methods.includes('before'))
    stop('after', `nothing on the Rust server would read \`rules.${plugin.name}\``)
  if (missing.length > 0)
    warn(
      `${of} has no ${list(missing)}: the Rust server does nothing for ${missing.length > 1 ? 'them' : 'it'}`,
    )
}
