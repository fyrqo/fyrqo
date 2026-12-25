/**
 * `fetchPublic` (RFC 0045 §9): the server's `fetch` for an address that a visitor typed. It goes to public addresses
 * only, and all of `server.fetch` holds for it: `outbound.ts` runs the call, and this module sends each of its requests.
 *
 * Between the check and the connection nothing may ask for the address again: a name can lead elsewhere a moment
 * later. No runtime's `fetch` takes an address beside a name, and each can send a request through a proxy of the
 * environment, which looks the name up itself. So the request goes out in `public-net.ts`.
 *
 * Cloudflare Workers have no private network to reach, and no way to choose the address: there an address in the URL is
 * checked, and the platform's `fetch` does the rest. A host with neither refuses every call.
 */
import { FETCH_ACCEPT_ENCODING } from '#config/defaults'
import { MOCK_FETCH_KEY } from '#config/keys'
import { fetchWith, RefusedAddress } from './outbound.ts'
import { isPublicAddress } from './public-address.ts'
import { exchange, hostNet, literalOf, mayBePublic, type Net, responseOf } from './public-net.ts'

/** The options of a `fetchPublic` call. One that says where a platform connects (`proxy`, `dispatcher`) is refused. */
export type FetchPublicInit = Pick<
  RequestInit,
  'method' | 'headers' | 'body' | 'redirect' | 'signal' | 'integrity'
>
const OPTIONS = new Set(['method', 'headers', 'body', 'duplex', 'redirect', 'signal', 'integrity'])

const refused = ({ hostname }: URL): RefusedAddress =>
  new RefusedAddress(`fetchPublic: ${hostname} does not lead to a public address`)

/** `work`, unless the call ends first. */
async function during<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  let stop = (): void => {}
  const over = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason)
    if (signal.aborted) stop()
    else signal.addEventListener('abort', stop, { once: true })
  })
  try {
    return await Promise.race([work, over])
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

/** The addresses to try for `url`, all of them checked. One that is not public spoils the name. */
async function addressesOf(url: URL, net: Net, signal: AbortSignal): Promise<string[]> {
  const literal = literalOf(url)
  if (literal !== undefined) return [literal]
  const found = await during(signal, net.lookup(url.hostname))
  if (found.length === 0 || !found.every(isPublicAddress)) throw refused(url)
  // IPv4 first: a machine that has no way to IPv6 may only find out by waiting.
  const v6 = (address: string): number => Number(address.includes(':'))
  return [...new Set(found)].sort((a, b) => v6(a) - v6(b))
}

/** How runtimes say that no connection was made: nothing was sent, so the name's next address may be tried. */
const NOT_CONNECTED = new Set([
  'ECONNREFUSED',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'EADDRNOTAVAIL',
  'EAFNOSUPPORT',
  'ConnectionRefused',
  'FailedToOpenSocket',
])
const notConnected = (e: unknown): boolean =>
  e instanceof Error && NOT_CONNECTED.has(String(Reflect.get(e, 'code')))

/** Sends one request to the address its URL leads to. */
async function sendTo(net: Net, url: URL, request: Request, signal: AbortSignal) {
  // A bad port of the Fetch standard, and `node:http` would take it for no port at all.
  if (url.port === '0') throw new Error('no server listens on port 0')
  if (!request.headers.has('accept')) request.headers.set('accept', '*/*')
  if (!request.headers.has('accept-encoding'))
    request.headers.set('accept-encoding', FETCH_ACCEPT_ENCODING)
  // A streamed body may never end.
  const body = new Uint8Array(await during(signal, request.arrayBuffer()))
  const addresses = await addressesOf(url, net, signal)
  for (const [i, address] of addresses.entries()) {
    signal.throwIfAborted()
    try {
      return await responseOf(net, await exchange(net, address, request, body, signal), request)
    } catch (e) {
      if (i + 1 === addresses.length || !notConnected(e)) throw e
    }
  }
  throw refused(url)
}

const isRedirect = (res: Response): boolean =>
  [301, 302, 303, 307, 308].includes(res.status) && res.headers.has('location')

/** `fetchPublic` with what connects: the host's own, or a test's. */
export function publicFetch(connect: () => Net | undefined) {
  const send = async (input: URL | Request, init: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input)
    if (!mayBePublic(url)) throw refused(url)
    // `mockFetch` of `fyrqo/test` answers here too, and no name is looked up then.
    const mocked = Reflect.get(globalThis.fetch, MOCK_FETCH_KEY) === true
    if (mocked || Reflect.get(globalThis, 'navigator')?.userAgent === 'Cloudflare-Workers')
      return globalThis.fetch(input, init)
    const net = connect()
    if (!net)
      throw new RefusedAddress(
        'fetchPublic: this host cannot connect to an address that was checked',
      )
    const request = new Request(input, init)
    const response = await sendTo(net, url, request, init.signal ?? request.signal)
    if (init.redirect !== 'error' || !isRedirect(response)) return response
    await response.body?.cancel()
    throw new Error('unexpected redirect')
  }
  return async (url: string | URL, init: FetchPublicInit = {}): Promise<Response> => {
    for (const [name, value] of Object.entries(init))
      if (value !== undefined && !OPTIONS.has(name))
        throw new TypeError(`fetchPublic: \`${name}\` is not one of its options`)
    // The server is told the name that was checked.
    const headers = new Headers(init.headers)
    headers.delete('host')
    return fetchWith(send, String(url), { ...init, headers })
  }
}

let net: Net | undefined

/**
 * `fetch` for an address that a visitor typed: a link to preview, a webhook to call. It goes to public addresses only:
 * a name is looked up once, refused when any of its addresses is private, loopback, link-local, shared or reserved, and
 * the connection goes to an address that was checked. Each redirect is checked the same way. A refusal is a
 * `TypeError`. The limits of `server.fetch` hold.
 */
export const fetchPublic: (url: string | URL, init?: FetchPublicInit) => Promise<Response> =
  /* @__PURE__ */ publicFetch(() => {
    net ??= hostNet()
    return net
  })
