/** The fyrqo crates the generated Rust depends on: their version, and how a crate's manifest names them. */
import { join } from 'node:path'
import pkg from '../../package.json' with { type: 'json' }

/**
 * The crates are released in lockstep with this CLI (same version), and the Rust it generates
 * targets exactly that crate API: pin it exactly.
 */
export const CRATE_VERSION: string = pkg.version

/**
 * A dependency line with cargo features added: `{ path = … }` or a version requirement, as `fyrqoDep` wrote it.
 * `defaults: false` turns the crate's default features off (the built-in plugins', RFC 0031 §1).
 */
export function withFeatures(dep: string, features: readonly string[], defaults = true): string {
  if (!features.length && defaults) return dep
  const parts = [
    ...(defaults ? [] : ['default-features = false']),
    ...(features.length ? [`features = ${JSON.stringify(features)}`] : []),
  ].join(', ')
  return dep.startsWith('{') ? dep.replace(/ }$/, `, ${parts} }`) : `{ version = ${dep}, ${parts} }`
}

/** The Cargo features of the built-in plugins an app uses (RFC 0031 §1): the `fyrqo` crate's and `fyrqo-server`'s. */
export interface BuiltinFeatures {
  fyrqo: readonly string[]
  server: readonly string[]
}

/** A dependency value for one of the fyrqo crates: a local path, or the crates.io version. */
export function fyrqoDep(name: string, crates: string | undefined): string {
  return crates
    ? `{ path = ${JSON.stringify(join(crates, name))} }`
    : JSON.stringify(`=${CRATE_VERSION}`)
}
