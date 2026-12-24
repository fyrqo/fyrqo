/**
 * Which requests a development server answers. It shows source code and changes files, and a page of another site can
 * reach it through the browser: so the request has to name a host that only this machine or the app itself can have.
 */
import { isIP } from 'node:net'
import { hostname } from 'node:os'
import { DEV_PATH_PREFIX } from '#config/defaults'
import type { ResolvedConfig } from './config.ts'
import { MORPH_PATH, RELOAD_PATH } from './dev-client.ts'
import { STACK_PATH } from './dev-stack.ts'

/** This machine's name, and the one that other devices of the network find it by (`my-laptop.local`). */
const machine = [hostname(), `${hostname().split('.')[0]}.local`].map((name) => name.toLowerCase())

/** A name as an address has it: `bücher.test` is `xn--bcher-kva.test`. */
export function inAddress(name: string): string {
  const dot = name.startsWith('.') ? '.' : ''
  return dot + (URL.parse(`http://${name.slice(dot.length)}`)?.hostname ?? name)
}

/** The host names of the app: `dev.hosts`, its service's, its languages' domains and its site's. */
export function devHosts({ dev, service, i18n }: ResolvedConfig): string[] {
  const site = i18n?.site ? URL.parse(i18n.site)?.host : undefined
  return [
    ...dev.hosts,
    ...(service?.hosts ?? []),
    ...Object.keys(i18n?.domains ?? {}),
    ...(site ? [site] : []),
  ].map((host) => inAddress(host.trim()))
}

/** The host a request asks for. `undefined`: it names none, as in HTTP/1.0, or something else than a host. */
function hostOf(request: Request): URL | undefined {
  const host = request.headers.get('host') ?? URL.parse(request.url)?.host
  if (!host || /[/@?#\s\\]/.test(host)) return undefined
  return URL.parse(`http://${host}`) ?? undefined
}

/** What the terminal has said: a page asks for many files, each with the same answer. */
const told = new Set<string>()

function refused(what: string, name?: string): Response {
  const shown = JSON.stringify(name)
  const text = `This development server does not answer ${what}${
    name
      ? ` ${shown}. To allow it, write dev: { hosts: [${shown}] } in fyrqo.config.ts, or start with --allow-host ${name}`
      : '.'
  }`
  if (!told.has(text) && told.size < 50) {
    told.add(text)
    console.warn(`  [fyrqo] 403: ${text}`)
  }
  return new Response(text, {
    status: 403,
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  })
}

/** The paths of the development server itself. */
const isTool = (path: string): boolean =>
  path.startsWith(DEV_PATH_PREFIX) || [RELOAD_PATH, MORPH_PATH, STACK_PATH].includes(path)

/**
 * The answer to a request that the server does not serve: one for a host name that is not in `named` (nor `localhost`,
 * an address, the machine's own name or `listening`, the name it listens on), and one for its own tools from a page of
 * somebody else.
 */
export function refuseHost(
  request: Request,
  named: readonly string[],
  listening: string,
): Response | undefined {
  const url = hostOf(request)
  if (!url) return new Response('The request has no Host header', { status: 400 })
  const known = (name: string): boolean =>
    named.some((n) => n === name || (n.startsWith('.') && `.${name}`.endsWith(n)))
  const name = url.hostname
  if (
    name !== 'localhost' &&
    !name.endsWith('.localhost') &&
    isIP(name.replace(/^\[|\]$/g, '')) === 0 &&
    ![...machine, listening.toLowerCase()].includes(name) &&
    !known(name)
  )
    return refused('for the host name', name)
  if (!isTool(new URL(request.url).pathname)) return undefined
  const origin = request.headers.get('origin')
  const site = request.headers.get('sec-fetch-site')
  if (origin === null) return site === 'cross-site' ? refused('pages of another site') : undefined
  // Behind a proxy the page has another address than the server: HTTPS, or a host name of its own.
  const page = URL.parse(origin)
  if (site === 'same-origin' || (page && (page.host === url.host || known(page.hostname))))
    return undefined
  return page?.hostname ? refused('pages of', page.hostname) : refused('pages of another site')
}
