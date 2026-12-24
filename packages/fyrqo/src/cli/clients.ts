/**
 * Clients from OpenAPI documents (RFC 0019 §4): `clients` in the config names each service's document (a URL, a
 * file or a package), and `fyrqo sync` writes `.fyrqo/types/clients/<name>.d.ts` from it. A URL is fetched by
 * `fyrqo sync` only: its copy is kept in a committed file, which builds read, so they stay offline and reproducible.
 */
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { CLIENTS_DIR, FETCH_TIMEOUT } from '#config/defaults'
import { writeIfChanged } from '#config/fs'
import { record } from '#config/guards'
import { clientDts, openapiVersion, operationsOf, serverUrl } from '#openapi/client-types'
import type { ClientConfig, ResolvedConfig } from './config.ts'

type Json = Record<string, unknown>

/** A client's name names its files: letters, digits, `_`, `-` and `.`, not first. */
const NAME = /^[A-Za-z\d_][\w.-]*$/

/** `clients` with each `cache` file made absolute. */
export function resolveClients(
  root: string,
  clients: Record<string, ClientConfig> | undefined,
): Record<string, Required<ClientConfig>> {
  const out: Record<string, Required<ClientConfig>> = {}
  for (const [name, c] of Object.entries(clients ?? {})) {
    // The name is a file name: one that climbs out of the folder is refused.
    if (!NAME.test(name))
      throw new Error(
        `[fyrqo] clients: "${name}" can't name a client (letters, digits, \`_\`, \`-\` and \`.\`).`,
      )
    out[name] = {
      openapi: c.openapi,
      cache: resolve(root, c.cache ?? join(CLIENTS_DIR, `${name}.json`)),
    }
  }
  return out
}

/** What a document reference is: a URL, a file (`./x.json`, an absolute path) or a package. */
export function sourceKind(spec: string): 'url' | 'file' | 'package' {
  if (/^https?:\/\//i.test(spec)) return 'url'
  if (spec.startsWith('.') || isAbsolute(spec) || /^[A-Za-z]:[\\/]/.test(spec)) return 'file'
  return 'package'
}

/** A document's text as JSON or YAML (by its name or media type; JSON first when neither says). */
export function parseDocument(text: string, name = ''): unknown {
  if (/\.ya?ml$|yaml/i.test(name)) return Bun.YAML.parse(text)
  try {
    return JSON.parse(text)
  } catch (e) {
    if (/^\s*[{[]/.test(text)) throw e
    return Bun.YAML.parse(text)
  }
}

/** The file of a package's document: the specifier's own file, else its `openapi.json` (or `.yaml`). */
function packageFile(spec: string, root: string): string {
  const candidates = /\.(json|ya?ml)$/i.test(spec)
    ? [spec]
    : ['openapi.json', 'openapi.yaml', 'openapi.yml'].map((f) => `${spec}/${f}`)
  for (const c of candidates) {
    try {
      return Bun.resolveSync(c, root)
    } catch {
      // A package's `exports` may not list the file: look in its folder.
      for (let dir = root; ; dir = dirname(dir)) {
        const file = join(dir, 'node_modules', c)
        if (existsSync(file)) return file
        if (dirname(dir) === dir) break
      }
    }
  }
  throw new Error(`no ${candidates.join(' or ')} in the installed packages`)
}

/** A document and where it was read from (a URL resolves relative `servers` against it). */
export interface LoadedDocument {
  doc: Json
  from: string
}

/**
 * Reads an OpenAPI 3.x document: fetches a URL, reads a file (from `root`) or a package's. Throws on anything else,
 * so a caller can say which client it was.
 */
export async function loadDocument(
  spec: string,
  root: string,
  fetcher: typeof fetch = fetch,
): Promise<LoadedDocument> {
  const kind = sourceKind(spec)
  let parsed: unknown
  let from = spec
  if (kind === 'url') {
    const res = await fetcher(spec, {
      headers: { accept: 'application/json, application/yaml;q=0.9, */*;q=0.1' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT),
    })
    if (!res.ok) throw new Error(`${spec} answered ${res.status}`)
    parsed = parseDocument(await res.text(), `${spec} ${res.headers.get('content-type') ?? ''}`)
  } else {
    // A bare name that is a file where it is read (`fyrqo api diff old.json new.json`) is that file.
    const local = resolve(root, spec)
    const file = kind === 'file' || existsSync(local) ? local : packageFile(spec, root)
    if (!existsSync(file)) throw new Error(`${file} doesn't exist`)
    parsed = parseDocument(readFileSync(file, 'utf8'), extname(file))
    from = file
  }
  const version = openapiVersion(parsed)
  const doc = record(parsed)
  if ('error' in version || !doc)
    throw new Error('error' in version ? version.error : 'not an object')
  return { doc, from }
}

/** What `syncClients` did for one client. */
export interface ClientSync {
  name: string
  /** The declarations file, absolute. */
  file: string
  /** Operations typed. */
  operations: number
  /** Which of them take a body that the client can't send, in words (`''` when it can send all). */
  unsent: string
  /** Why the client has no (new) types, when that is so. */
  warning?: string
}

/**
 * Writes `.fyrqo/types/clients/<name>.d.ts` for each client and removes those of clients no longer configured.
 * `offline` (a build): a URL's document is read from its cache, never fetched. Else (`fyrqo sync`) it is fetched
 * and its cache rewritten; when the fetch fails, the cache is used and the result says why.
 */
export async function syncClients(
  config: Pick<ResolvedConfig, 'root' | 'workDir' | 'clients'>,
  options: { offline: boolean; fetch?: typeof fetch },
): Promise<ClientSync[]> {
  const dir = join(config.workDir, 'types', 'clients')
  const results: ClientSync[] = []
  for (const [name, client] of Object.entries(config.clients)) {
    const file = join(dir, `${name}.d.ts`)
    const result: ClientSync = { name, file, operations: 0, unsent: '' }
    results.push(result)
    let loaded: LoadedDocument | undefined
    try {
      loaded = await readClient(config.root, client, options)
    } catch (e) {
      const why = messageOf(e)
      result.warning = why
      // Offline, the copy was what failed; online, a service that is down leaves the last copy in use.
      if (options.offline || sourceKind(client.openapi) !== 'url' || !existsSync(client.cache))
        continue
      try {
        loaded = { doc: readCache(client.cache), from: client.openapi }
        result.warning = `${why}; typed from the copy in ${client.cache}`
      } catch (e) {
        result.warning = `${why}; ${messageOf(e)}`
        continue
      }
    }
    const { doc, from } = loaded
    const dts = clientDts(name, doc, { source: client.openapi, baseUrl: serverUrl(doc, from) })
    writeIfChanged(file, dts)
    Object.assign(result, operationsOf(doc))
  }
  // A client taken out of the config takes its types with it.
  if (existsSync(dir))
    for (const f of readdirSync(dir))
      if (f.endsWith('.d.ts') && !Object.hasOwn(config.clients, f.slice(0, -5)))
        rmSync(join(dir, f), { force: true })
  return results
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** A document `fyrqo sync` kept: a committed file, which a merge can leave broken. */
function readCache(file: string): Json {
  let doc: Json | undefined
  try {
    doc = record(JSON.parse(readFileSync(file, 'utf8')))
  } catch (e) {
    throw new Error(`${file}: ${messageOf(e)}`)
  }
  if (!doc) throw new Error(`${file} is not a document`)
  return doc
}

/** One client's document: a URL's from the network (then cached) or, offline, from its cache. */
export async function readClient(
  root: string,
  client: Required<ClientConfig>,
  options: { offline: boolean; fetch?: typeof fetch },
): Promise<LoadedDocument> {
  if (sourceKind(client.openapi) !== 'url') return loadDocument(client.openapi, root)
  if (options.offline) {
    if (!existsSync(client.cache))
      throw new Error(`no copy in ${client.cache} yet: run \`fyrqo sync\` (builds never fetch)`)
    return { doc: readCache(client.cache), from: client.openapi }
  }
  const loaded = await loadDocument(client.openapi, root, options.fetch)
  // Stable text: the same document is the same file, and a change shows in the diff of the commit.
  writeIfChanged(client.cache, `${JSON.stringify(loaded.doc, null, 2)}\n`)
  return loaded
}
