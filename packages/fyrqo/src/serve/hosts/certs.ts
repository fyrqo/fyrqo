/**
 * `server.tls` read from disk for the TypeScript hosts: the certificate files (or PEM text), the client CA, and the
 * self-signed certificate kept in `.fyrqo/tls/` (RFC 0031 §4). `node:fs` and `node:crypto`, which Bun and Deno have too.
 */
import { createPublicKey } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readEnv } from '#config'
import { ENV_WORK_DIR, TLS_SELF_SIGNED_DAYS, TLS_SELF_SIGNED_DIR, WORK_DIR } from '#config/defaults'
import type { TlsOptions } from '#spec'
import { fromPem } from '../der.ts'
import { type TlsMaterial, tlsSettings } from '../tls.ts'
import { certificateFacts, selfSigned } from '../x509.ts'

/** PEM text as given, or the file it names. */
const isPem = (value: string): boolean => value.trimStart().startsWith('-----BEGIN')
const pemOf = (value: string, what: string): string => {
  if (isPem(value)) return value
  try {
    return readFileSync(value, 'utf8')
  } catch (e) {
    // The reason only: never the value, which may be a key pasted without its PEM header (an Ed25519 key in base64
    // is as short as a path), nor the file's text.
    const code = e instanceof Error && 'code' in e ? String(e.code) : 'unreadable'
    throw new Error(
      `[fyrqo] server.tls.${what}: can't read the file it names (${code}): give a PEM file or the PEM text`,
    )
  }
}

/**
 * The folder self-signed certificates are kept in: `.fyrqo/tls/`, or under `FYRQO_WORK_DIR` (the server's `env`
 * first, then the process's).
 */
export function selfSignedDir(env: Readonly<Record<string, unknown>> = {}): string {
  const own = env[ENV_WORK_DIR]
  return join(
    (typeof own === 'string' && own) || readEnv(ENV_WORK_DIR) || WORK_DIR,
    TLS_SELF_SIGNED_DIR,
  )
}

/** Whether two lists name the same names, in any order. */
const sameNames = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n')

/** Whether the certificate `der` holds the public half of `key`. (Deno does not have Node's `checkPrivateKey`.) */
const isKeyOf = (der: Uint8Array, key: string): boolean =>
  Buffer.from(der).includes(createPublicKey(key).export({ type: 'spki', format: 'der' }))

/** Writes `text` to `path` through a temporary file, so a reader never sees half of it. */
function writeAtomic(path: string, text: string, mode: number): void {
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, text, { mode })
  // `mode` applies to a new file only, and the process's umask may have narrowed it: set it again.
  chmodSync(temp, mode)
  renameSync(temp, path)
}

/**
 * The self-signed certificate for `names` in `dir`: the one kept there while it is valid, covers the same names and has
 * its key (two servers that start at once write both files), else a new one (written there, the key readable by this
 * user only). Both runtimes keep it in the same files.
 */
export async function selfSignedFiles(
  dir: string,
  names: readonly string[],
  days: number,
  now = new Date(),
): Promise<{ cert: string; key: string; made: boolean }> {
  const certPath = join(dir, 'cert.pem')
  const keyPath = join(dir, 'key.pem')
  try {
    const cert = readFileSync(certPath, 'utf8')
    const key = readFileSync(keyPath, 'utf8')
    const [der] = fromPem(cert, 'CERTIFICATE')
    if (der && isKeyOf(der, key)) {
      const facts = certificateFacts(der)
      if (Date.parse(facts.notAfter) > now.getTime() && sameNames(facts.names, names))
        return { cert, key, made: false }
    }
  } catch {
    // None yet, or not one this reads: a new one.
  }
  const made = await selfSigned(names, days, now)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  writeAtomic(keyPath, made.key, 0o600)
  writeAtomic(certPath, made.cert, 0o644)
  return { ...made, made: true }
}

/**
 * `server.tls` as the TypeScript hosts apply it. `names`: what a self-signed certificate covers; `env`: the server's
 * bindings (where it is kept).
 */
export async function loadTls(
  tls: TlsOptions,
  names: readonly string[],
  env: Readonly<Record<string, unknown>> = {},
): Promise<TlsMaterial> {
  const settings = tlsSettings(tls)
  const client = tls.clientCa
    ? { clientCa: pemOf(tls.clientCa, 'clientCa'), clientCert: settings.clientCert }
    : {}
  const base = { http3: settings.http3, reload: settings.reload, ...client }
  if (tls.cert && tls.key) {
    const files = !isPem(tls.cert) && !isPem(tls.key) ? { cert: tls.cert, key: tls.key } : undefined
    return {
      ...base,
      cert: pemOf(tls.cert, 'cert'),
      key: pemOf(tls.key, 'key'),
      ...(files ? { files } : {}),
    }
  }
  if (tls.cert || tls.key)
    throw new Error(
      '[fyrqo] server.tls: `cert` and `key` go together (with neither, a self-signed certificate is made)',
    )
  const dir = selfSignedDir(env)
  const made = await selfSignedFiles(dir, names, tls.selfSignedDays ?? TLS_SELF_SIGNED_DAYS)
  return { ...base, cert: made.cert, key: made.key, selfSigned: join(dir, 'cert.pem') }
}
