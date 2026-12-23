/**
 * Where a server listens (RFC 0031 §4): `server.listen`'s addresses, or `port` and `host`. The Rust server reads
 * them the same way (`crates/fyrqo-server/src/listen.rs`); `crates/fyrqo/tests/fixtures/listen-addresses.json`
 * holds the cases both check.
 */
import { ipBytes } from '#config/ip'
import { canonicalName } from './x509.ts'

/** One address: a TCP host and port, or a Unix socket's path. */
export type Address =
  | {
      kind: 'tcp'
      host: string
      port: number
      /** IPv6 only: set when the list has an IPv4 address on the same port, so both can open. */
      v6Only?: boolean
    }
  | { kind: 'unix'; path: string }

const PORT = /^(0|[1-9]\d{0,4})$/
const NAME = /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/

const bad = (text: string, why: string): Error =>
  new Error(`[fyrqo] server.listen: "${text}" ${why}`)

/** `host:port`, `[ipv6]:port` or `unix:/path`. Throws, naming the address, on anything else. */
export function parseAddress(text: string): Address {
  if (text.startsWith('unix:')) {
    const path = text.slice(5)
    if (!path) throw bad(text, 'has no socket path')
    return { kind: 'unix', path }
  }
  const colon = text.lastIndexOf(':')
  if (colon < 0) throw bad(text, 'has no port (`host:port`, `[ipv6]:port` or `unix:/path`)')
  const port = text.slice(colon + 1)
  if (!PORT.test(port) || Number(port) > 65_535) throw bad(text, 'has a port outside 0 to 65535')
  let host = text.slice(0, colon)
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1)
    if (!host.includes(':') || !ipBytes(host)) throw bad(text, 'is not an IPv6 address in brackets')
  } else if (host.includes(':')) throw bad(text, 'is IPv6 without brackets (`[::1]:3000`)')
  else if (!NAME.test(host)) throw bad(text, 'has no host name or address before the port')
  return { kind: 'tcp', host: canonicalName(host), port: Number(port) }
}

/** An address as it was written (`[::1]:3000`, `unix:/run/app.sock`), for messages and banners. */
export function addressText(a: Address): string {
  if (a.kind === 'unix') return `unix:${a.path}`
  return `${a.host.includes(':') ? `[${a.host}]` : a.host}:${a.port}`
}

/** What decides the addresses: the deploy-time values, then the config. */
export interface ListenInputs {
  /** `--port` / `PORT` and `--host` / `HOST`, when given. */
  deployPort?: number | undefined
  deployHost?: string | undefined
  listen?: readonly string[] | undefined
  port?: number | undefined
  host?: string | undefined
  /** The defaults of `port` and `host`. */
  defaultPort: number
  defaultHost: string
}

/**
 * The addresses to open, and what to say about the precedence. `--port`/`--host` (or `PORT`/`HOST`) win: a deploy
 * names one address, as it always has. Without them, `server.listen` replaces `server.port` and `server.host`.
 * Without it, `port` and `host` are the one address.
 */
export function addresses(inputs: ListenInputs): { list: Address[]; notes: string[] } {
  const notes: string[] = []
  const deployed = inputs.deployPort !== undefined || inputs.deployHost !== undefined
  const listed = inputs.listen && inputs.listen.length > 0 ? inputs.listen : undefined
  let list: Address[]
  if (listed && !deployed) {
    if (inputs.port !== undefined || inputs.host !== undefined)
      notes.push('[fyrqo] server.listen is set: server.port and server.host are not used')
    list = listed.map(parseAddress)
  } else {
    if (listed)
      notes.push('[fyrqo] --port / --host (or PORT / HOST) are set: they replace server.listen')
    const host = inputs.deployHost ?? inputs.host ?? inputs.defaultHost
    const port = inputs.deployPort ?? inputs.port ?? inputs.defaultPort
    list = [parseAddress(`${host.includes(':') ? `[${host}]` : host}:${port}`)]
  }
  // `[::]:3000` next to `0.0.0.0:3000`: the IPv6 socket takes IPv6 only, or the second bind finds the port taken.
  const v4Ports = new Set(
    list.flatMap((a) => (a.kind === 'tcp' && !a.host.includes(':') && a.port ? [a.port] : [])),
  )
  return {
    list: list.map((a) =>
      a.kind === 'tcp' && a.host.includes(':') && v4Ports.has(a.port) ? { ...a, v6Only: true } : a,
    ),
    notes,
  }
}

/** Hosts that name no one host: listening on every interface. */
const WILDCARDS = new Set(['0.0.0.0', '::'])

/**
 * The names a self-signed certificate covers: `localhost`, `127.0.0.1`, `::1`, then every listen address's host that
 * names one host, each once, canonical (lowercase names, RFC 5952 addresses).
 */
export function certificateNames(
  list: readonly Address[],
  extra: readonly string[] = [],
): string[] {
  const out = ['localhost', '127.0.0.1', '::1']
  for (const name of [...list.flatMap((a) => (a.kind === 'tcp' ? [a.host] : [])), ...extra]) {
    const c = canonicalName(name)
    if (!WILDCARDS.has(c) && !out.includes(c)) out.push(c)
  }
  return out
}
