import { TLS_HTTP3, TLS_RELOAD } from '#config/defaults'
import type { ServeOptions } from './types.ts'

type Tls = NonNullable<ServeOptions['tls']>

/**
 * Says at start what `server.tls` asks for that this host can't give: HTTP/3 (the Rust server has it; `http3: false`
 * quiets this), and HTTP/2 or certificate reload where the host lacks them.
 */
export function tlsNotes(tls: Tls, host: string, has: { http2: boolean; reload: boolean }): void {
  if (tls.http3 ?? TLS_HTTP3)
    console.warn(
      `[fyrqo] HTTP/3 needs the Rust server; ${host} serves ${has.http2 ? 'HTTP/2 and ' : ''}HTTP/1.1 over TLS (server.tls.http3: false to say so)`,
    )
  else if (!has.http2) console.warn(`[fyrqo] ${host} serves HTTP/1.1 over TLS, without HTTP/2`)
  if (!has.reload && (tls.reload ?? TLS_RELOAD) > 0)
    console.warn(`[fyrqo] ${host} reads the certificate at start: restart it to use a renewed one`)
}

/**
 * Checks the certificate and key every `server.tls.reload` seconds (never at `0`) and calls `apply` when either
 * changed. A renewal that fails to load keeps the certificate in use. Returns the stop function.
 */
export function watchCertificate(
  tls: Tls,
  stamp: (path: string) => number | undefined,
  apply: () => void,
): () => void {
  const every = tls.reload ?? TLS_RELOAD
  if (every <= 0) return () => {}
  const read = (): string => `${stamp(tls.cert)}:${stamp(tls.key)}`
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
  }, every * 1000)
  // The check never keeps the process alive on its own.
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) timer.unref()
  return () => clearInterval(timer)
}
