/**
 * Body codecs on the Rust runtime (RFC 0031 §6). `codecs` in `src/hooks.ts` are TypeScript: the Rust build leaves
 * them out, with every codec written as one `{ type, decode, encode }` object. The Rust server has the codecs of the
 * app's crates (`#[fyrqo::codec("type")]` on a type implementing `fyrqo::codec::Codec`); a TS codec with no Rust
 * codec of its type runs on the TS runtime only, and the build warns, naming it.
 */
import { type Node, rustStr, unwrapTs } from './emit.ts'
import type { ModuleScan } from './module.ts'
import { exported } from './reexports.ts'

/** A codec of an app's crate: its media type and the Rust path of its type. */
export interface RustCodec {
  type: string
  path: string
}

const key = (p: Node): string | undefined =>
  p.type === 'Property' || p.type === 'MethodDefinition'
    ? p.key?.type === 'Identifier'
      ? p.key.name
      : typeof p.key?.value === 'string'
        ? p.key.value
        : undefined
    : undefined

/** Whether `init` is a codec written as one object: `{ type, decode, encode }` (with `satisfies` or `as`). */
export function isCodecLiteral(init: Node | null | undefined): boolean {
  const n = init ? unwrapTs(init) : undefined
  if (n?.type !== 'ObjectExpression') return false
  const props: Node[] = n.properties
  const keys = new Set(props.map(key))
  return keys.has('type') && keys.has('decode') && keys.has('encode')
}

/** A codec object's `type`, when it is a string literal. */
function literalType(n: Node): string | undefined {
  const props: Node[] = n.properties
  for (const p of props) {
    if (key(p) !== 'type') continue
    const v = unwrapTs(p.value)
    if (v.type === 'Literal' && typeof v.value === 'string') return v.value
    if (v.type === 'TemplateLiteral' && v.expressions.length === 0)
      return v.quasis[0]?.value?.cooked
  }
  return undefined
}

/** The object a codec's name in `scan` is: a const of the module, or of a module it imports (`./codecs.ts`). */
function codecObject(
  scan: ModuleScan,
  name: string,
  resolve: (scan: ModuleScan, source: string) => ModuleScan | undefined,
): Node | undefined {
  const own = scan.locals.get(name)?.init
  if (own) return unwrapTs(own)
  for (const imp of scan.imports) {
    const specs: Node[] = imp.node.specifiers ?? []
    const spec = specs.find((x) => x.type === 'ImportSpecifier' && x.local.name === name)
    if (!spec || !imp.source.startsWith('.')) continue
    const from = resolve(scan, imp.source)
    const found = from && exported(from, spec.imported.name ?? spec.imported.value, resolve)
    const init = found?.module?.locals.get(found.local)?.init
    return init ? unwrapTs(init) : undefined
  }
  return undefined
}

/** The codecs `src/hooks.ts` lists: each named as written, with its type when the build can read it. */
export function hooksCodecs(
  hooks: ModuleScan | undefined,
  resolve: (scan: ModuleScan, source: string) => ModuleScan | undefined,
): { name: string; type?: string }[] | undefined {
  const local = hooks?.exports.get('codecs')
  const decl = local ? hooks?.locals.get(local) : undefined
  if (!hooks || !decl) return undefined
  const init = decl.init ? unwrapTs(decl.init) : undefined
  if (init?.type !== 'ArrayExpression') return [{ name: local ?? 'codecs' }]
  const elements: (Node | null)[] = init.elements
  return elements.flatMap((el) => {
    if (!el) return []
    const e = unwrapTs(el)
    const object = e.type === 'Identifier' ? codecObject(hooks, e.name, resolve) : e
    const type = object?.type === 'ObjectExpression' ? literalType(object) : undefined
    const name = e.type === 'Identifier' ? e.name : (type ?? hooks.source.slice(e.start, e.end))
    return [type === undefined ? { name } : { name, type }]
  })
}

/** The warning for each TS codec no Rust codec of the crates has the type of. */
export function codecWarnings(
  listed: { name: string; type?: string }[],
  rust: readonly RustCodec[],
): string[] {
  const types = new Set(rust.map((c) => c.type.toLowerCase()))
  return listed
    .filter((c) => c.type === undefined || !types.has(c.type.toLowerCase()))
    .map(
      (c) =>
        `codec \`${c.name}\`${c.type ? ` (${c.type})` : ''} in src/hooks.ts has no Rust half: it runs on the TS runtime only. On the Rust server its type is not read (a 415 where a route declares a body) nor sent; add a \`#[fyrqo::codec("${c.type ?? 'type'}")]\` type to a crate.`,
    )
}

/** `b = b.codecs(…);` for an app with `codecs`: the crates' codecs, each checked against the type it declares. */
export function codecsLine(rust: readonly RustCodec[]): string {
  const list = rust.map(
    (c) => `fyrqo::codec::declared(${rustStr(c.type)}, std::sync::Arc::new(${c.path}::default()))`,
  )
  return `  b = b.codecs(vec![${list.join(', ')}]);\n`
}
