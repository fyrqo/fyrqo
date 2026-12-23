import { parseSync } from 'oxc-parser'
import { isRustFactory } from '#config/guards'
import { type AnyNode, asNode, asNodes, unwrapTs } from '../ast.ts'
import { stripServerExports } from '../server-exports.ts'
import { rustStr } from './emit.ts'
import { PortableError, TS_ONLY_DRIVERS } from './errors.ts'

/** A factory path resolved by the build. The factory returns an Arc implementing the slot's trait. */
export type RustDriver = { maker: string } & (
  | { store: 'db' | 'kv' | 'files' }
  | { store: 'dbs' | 'kvs'; name: string }
)

function slot(driver: RustDriver): string {
  return 'name' in driver ? `${driver.store}.${driver.name}` : driver.store
}

/** A config value may select a factory in an app crate, never supply source code. */
export function driverLines(
  drivers: readonly RustDriver[],
  crates: readonly { ident: string }[],
): string {
  return drivers
    .map((driver) => {
      const { maker, store } = driver
      const [ident] = maker.split('::')
      if (!isRustFactory(maker) || !crates.some((c) => c.ident === ident)) {
        throw new Error(
          `[fyrqo] data.${slot(driver)}.driver.rust must name a factory such as "my_store::driver" in backend.crate or a workspace member. Found ${JSON.stringify(maker)}.`,
        )
      }
      const call =
        'name' in driver
          ? `${store === 'dbs' ? 'named_db' : 'named_kv'}(${rustStr(driver.name)}, ${maker}())`
          : `${store}(${maker}())`
      return `  b = b.${call};\n`
    })
    .join('')
}

function propName(key: unknown): string | undefined {
  const node = asNode(key)
  if (node?.type === 'Identifier' && typeof node.name === 'string') return node.name
  return node?.type === 'Literal' && typeof node.value === 'string' ? node.value : undefined
}

/**
 * Each TS implementation in the hooks file needs a corresponding Rust factory. Remove just that
 * export and its private dependencies. Other hooks are compiled and checked as usual.
 */
export function nativeHooks(file: string, source: string, drivers: readonly RustDriver[]): string {
  if (!drivers.length || !source.includes('drivers')) return source
  const keys = new Set(drivers.map(slot))
  const parsed = parseSync(file, source, { lang: 'ts' })
  if (parsed.errors.some((e) => e.severity === 'Error')) return source // scanModule prints the parse error
  const fail = (at: number): never => {
    throw new PortableError(
      'Write `export const drivers = { kv, db, files, kvs: { cache } }` with explicit keys for a Rust build. A driver implementation can come from any TypeScript module.',
      file,
      source,
      at,
    )
  }
  const inspect = (object: AnyNode, group = '') => {
    const init = unwrapTs(object)
    if (init.type !== 'ObjectExpression') fail(init.start)
    for (const property of asNodes(init.properties)) {
      const name = propName(property.key)
      const value = asNode(property.value)
      if (
        !name ||
        !value ||
        property.computed ||
        property.type !== 'Property' ||
        property.kind !== 'init'
      )
        return fail(property.start)
      if (!group && (name === 'dbs' || name === 'kvs')) {
        inspect(value, `${name}.`)
      } else if (!keys.has(group + name)) {
        const instead = group ? undefined : TS_ONLY_DRIVERS.get(name)
        throw new PortableError(
          instead
            ? `drivers.${name} works on the TypeScript servers only: the generated Rust server takes none. ${instead} Or use portable: false for a TypeScript-only app.`
            : `drivers.${group}${name} has no Rust implementation. Set data.${group}${name}.driver.rust to a factory in your crate, or use portable: false for a TypeScript-only app.`,
          file,
          source,
          property.start,
        )
      }
    }
  }
  for (const stmt of asNodes(parsed.program.body)) {
    if (stmt.type !== 'ExportNamedDeclaration') continue
    if (asNodes(stmt.specifiers).some((s) => propName(s.exported) === 'drivers')) fail(stmt.start)
    const decl = asNode(stmt.declaration)
    if (decl?.type !== 'VariableDeclaration') continue
    const entries = asNodes(decl.declarations)
    for (const entry of entries) {
      if (propName(entry.id) !== 'drivers') continue
      const init = asNode(entry.init)
      if (!init || entries.length !== 1 || decl.kind !== 'const') return fail(entry.start)
      inspect(init)
      return stripServerExports(source, parsed.program, { omitted: new Set(['drivers']) })
    }
  }
  return source
}
