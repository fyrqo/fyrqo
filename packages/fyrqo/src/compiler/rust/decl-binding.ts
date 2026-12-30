/** What a declaration of a module is called in Rust, and what code that uses it finds there. */
import { EXPORT_WRAPPER_PREFIX } from '#config/defaults'
import { constantBinding, stateBinding } from './constants.ts'
import type { Binding } from './emit.ts'
import { given } from './members.ts'
import type { Decl, ModuleScan } from './module.ts'
import { OWN, rustName } from './names.ts'
import { preferenceName, storeOf } from './store-module.ts'

/** Rust identifiers for declarations. */
export const declRust = (d: Decl): string => {
  if (d.kind === 'component') return `c_${rustName(d.name, OWN.body)}`
  const safe = rustName(d.name)
  if (d.kind === 'fn') return `f_${safe}`
  if (d.kind === 'const') return `k_${safe}`
  if (d.kind === 'rust') return d.rust as string
  return `S_${safe}`
}

/** The name a declaration is exported under. */
export const exportedAs = (scan: ModuleScan, d: Decl): string | undefined =>
  [...scan.exports].find(([, local]) => local === d.name)?.[0]

/** The binding another module (or this one) sees for a declaration. */
export function bindingFor(scan: ModuleScan, d: Decl): Binding {
  const pref = preferenceName(scan, d)
  if (pref !== undefined) return { kind: 'preference', name: pref }
  const store = storeOf(scan, d)
  if (store) return { kind: 'storeDef', shape: store.shape }
  const path = `super::${scan.rust}::${declRust(d)}`
  switch (d.kind) {
    case 'rust': {
      const segs = (d.rust as string).split('::')
      const last = segs.pop() as string
      return {
        kind: 'rust',
        path: d.rust as string,
        wrapper: [...segs, `${EXPORT_WRAPPER_PREFIX}${last}`].join('::'),
      }
    }
    case 'component':
      return { kind: 'component', path }
    case 'fn': {
      const runs = given(scan.kind, exportedAs(scan, d))
      // It takes a context, which only the runtime has.
      if (runs?.ctx) return { kind: 'closure', node: d.node }
      const params = Math.max(d.params ?? 0, runs ? 1 : 0)
      const source = d.fn && { fn: d.fn, file: scan.file, source: scan.source }
      return { kind: 'fn', path, async: !!d.async, params, ...(source ? { source } : {}) }
    }
    case 'const':
      return constantBinding(scan, d.name, d.init)
    case 'state':
      return stateBinding(scan.rust, d.name, d.init)
  }
}
