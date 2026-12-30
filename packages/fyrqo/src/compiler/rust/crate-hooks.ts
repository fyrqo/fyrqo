/** Hooks that a crate of the app has. */
import { EXPORT_WRAPPER_PREFIX } from '#config/defaults'
import type { Node } from './emit.ts'
import type { ModuleScan } from './module.ts'

/**
 * The Rust path of a hook `name` imports from a crate (`import { auth } from 'rust:server'`, a `#[fyrqo::before]`
 * function), from its wrapper's path when the crates are known; `undefined` when `name` is no such import.
 */
export function crateHookPath(
  scan: ModuleScan,
  name: string,
  rustExports?: Map<string, string>,
): string | undefined {
  for (const imp of scan.imports) {
    const src = imp.source
    if (!src.startsWith('rust:') || imp.node.importKind === 'type') continue
    const specs: Node[] = imp.node.specifiers ?? []
    for (const spec of specs) {
      if (spec.local.name !== name || spec.type !== 'ImportSpecifier') continue
      const imported: unknown = spec.imported.name ?? spec.imported.value
      if (typeof imported !== 'string') continue
      const crate = src.slice(5).replace(/-/g, '_').replace(/\//g, '::')
      const wrapper = rustExports?.get(`${crate}.${imported}`)
      return wrapper
        ? wrapper.replace(new RegExp(`${EXPORT_WRAPPER_PREFIX}${imported}$`), imported)
        : `${crate}::${imported}`
    }
  }
  return undefined
}
