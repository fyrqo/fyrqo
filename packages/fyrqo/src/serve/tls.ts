import { readEnv } from '#config'
import {
  ENV_STAGE,
  ENV_TLS_CERT,
  ENV_TLS_KEY,
  TLS_CLIENT_CERT,
  TLS_HTTP3,
  TLS_RELOAD,
} from '#config/defaults'
import type { ClientCert, TlsOptions } from '#spec'

/** TLS as a host applies it: the PEM text, the files to watch for a renewal, and mutual TLS. */
export interface TlsMaterial {
  cert: string
  key: string
  /** The files the certificate and key came from, when both are files: watched every `reload` seconds. */
  files?: { cert: string; key: string }
  /** Mutual TLS: the CA certificates (PEM) a client certificate must be signed by, and whether one is required. */
  clientCa?: string
  clientCert?: ClientCert
  /** Made here (`tls: true`, or no `cert` and `key`): where it is kept. */
  selfSigned?: string
  http3: boolean
  reload: number
}

/** What a host can do with `server.tls`. */
export interface TlsAbilities {
  http2: boolean
  http3?: boolean
  reload: boolean
  /** Ask for a client certificate and read it (`clientCa`). */
  clientCert: boolean
}

/**
 * Says at start what `server.tls` asks for that this host can't give: HTTP/3, HTTP/2,
 * certificate reload or client certificates where the host lacks them. A client certificate the app requires and the
 * host can't check stops the start: serving without it would let anyone in.
 */
export function tlsNotes(tls: TlsMaterial, host: string, has: TlsAbilities): void {
  if (tls.http3 && !has.http3)
    console.warn(
      `[fyrqo] HTTP/3 is unavailable on this ${host} listener. Serving ${has.http2 ? 'HTTP/2 and ' : ''}HTTP/1.1 over TLS (server.tls.http3: false to say so)`,
    )
  else if (!has.http2) console.warn(`[fyrqo] ${host} serves HTTP/1.1 over TLS, without HTTP/2`)
  if (!has.reload && tls.files && tls.reload > 0)
    console.warn(`[fyrqo] ${host} reads the certificate at start: restart it to use a renewed one`)
  if (tls.clientCa && !has.clientCert) {
    if (tls.clientCert === 'require')
      throw new Error(
        `[fyrqo] server.tls.clientCa: ${host} can't ask for client certificates, so it can't require one. Run it on Bun, Node or the Rust server, or set clientCert: 'request'.`,
      )
    console.warn(
      `[fyrqo] server.tls.clientCa: ${host} can't ask for client certificates; ctx.tls.peer stays undefined`,
    )
  }
  // In `dev` and `preview` a self-signed certificate is what was asked for; in production, clients won't trust it.
  const stage = readEnv(ENV_STAGE)
  if (tls.selfSigned && stage !== 'dev' && stage !== 'preview')
    console.warn(
      `[fyrqo] server.tls: a self-signed certificate (${tls.selfSigned}), which clients won't trust. Give cert and key (or ${ENV_TLS_CERT} / ${ENV_TLS_KEY}) where real clients connect.`,
    )
}

/** `server.tls`'s plain settings, with their defaults. */
export function tlsSettings(
  tls: TlsOptions,
): Pick<TlsMaterial, 'http3' | 'reload'> & { clientCert: ClientCert } {
  if (tls.clientCert && !tls.clientCa)
    console.warn('[fyrqo] server.tls.clientCert has no effect without clientCa')
  return {
    http3: tls.http3 ?? TLS_HTTP3,
    reload: tls.reload ?? TLS_RELOAD,
    clientCert: tls.clientCert ?? TLS_CLIENT_CERT,
  }
}

/**
 * Checks the certificate and key every `server.tls.reload` seconds (never at `0`, nor without files) and calls
 * `apply` when either changed. A renewal that fails to load keeps the certificate in use. Returns the stop function.
 */
export function watchCertificate(
  tls: TlsMaterial,
  stamp: (path: string) => number | undefined,
  apply: () => void,
): () => void {
  const files = tls.files
  if (!files || tls.reload <= 0) return () => {}
  const read = (): string => `${stamp(files.cert)}:${stamp(files.key)}`
  let seen = read()
  const timer = setInterval(() => {
    const now = read()
    if (now === seen || now.includes('undefined')) return
    try {
      apply()
      seen = now
    } catch (e) {
      console.error(
        `[fyrqo] server.tls: ${e instanceof Error ? e.message : e} (the certificate in use stays)`,
      )
    }
  }, tls.reload * 1000)
  // The check never keeps the process alive on its own.
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) timer.unref()
  return () => clearInterval(timer)
}
