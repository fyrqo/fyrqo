/** The fyrqo crates the generated Rust depends on: their version, and how a crate's manifest names them. */
import { join } from 'node:path'
import pkg from '../../package.json' with { type: 'json' }

/**
 * The crates are released in lockstep with this CLI (same version), and the Rust it generates
 * targets exactly that crate API: pin it exactly.
 */
export const CRATE_VERSION: string = pkg.version

/** A dependency value for one of the fyrqo crates: a local path, or the crates.io version. */
export function fyrqoDep(name: string, crates: string | undefined): string {
  return crates
    ? `{ path = ${JSON.stringify(join(crates, name))} }`
    : JSON.stringify(`=${CRATE_VERSION}`)
}
