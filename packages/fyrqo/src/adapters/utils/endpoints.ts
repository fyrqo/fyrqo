/**
 * What a prerendered endpoint's answer said besides its body. A file keeps none of it, and its name does not always tell
 * its type (`/api/plans`, a feed at `/feed`), so the build writes the headers down for whoever sends the file: Fyrqo's
 * own servers (`static.endpoints` in `serve.json`), and hosts as header rules.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { type FileRule, type HeaderRule, resolveHeaders } from '#config/headers'
import { mediaType } from '#config/http'
import { fileAddress } from '#config/paths'
import type { ServeOptions } from '#spec'

/** The headers of each endpoint's answer, by the path of its file in the client folder (`/api/plans`). */
export type EndpointHeaders = Record<string, Record<string, string>>

/** What a server says anew each time, of the bytes it sends or to one visitor: never the file's. */
const SENT_ANEW = new Set([
  'accept-ranges',
  'age',
  'connection',
  'content-length',
  'content-range',
  'date',
  'etag',
  'keep-alive',
  'last-modified',
  'ratelimit',
  'ratelimit-policy',
  'server-timing',
  'set-cookie',
  'transfer-encoding',
  'vary',
])

/** The headers an endpoint's file keeps. `rules`: the app's own, which count for the file as they do for the answer. */
export function endpointHeaders(
  headers: Headers,
  path: string,
  rules: readonly HeaderRule[] = [],
): Record<string, string> {
  const said = resolveHeaders(rules, path)
  return Object.fromEntries(
    [...headers].filter(
      ([name, value]) =>
        name === 'content-type' || (!SENT_ANEW.has(name) && said.get(name) !== value),
    ),
  )
}

/** The body of a rendered answer, and the headers kept of it: of a page its type, of an endpoint what it said. */
export async function fileAnswer(
  response: Response,
  page: boolean,
  path: string,
  rules?: readonly HeaderRule[],
): Promise<{ blob: Blob; headers: Record<string, string> }> {
  const blob = await response.blob()
  // Bun names the type of a text on its body alone.
  const type = response.headers.get('content-type') || blob.type
  const own = page ? {} : endpointHeaders(response.headers, path, rules)
  return { blob, headers: { ...own, ...(type ? { 'content-type': type } : {}) } }
}

/** Whether a host knows the type by the ending of the file's name. */
const toldByName = (file: string, type: string): boolean =>
  mediaType(type) === mediaType(Bun.file(file).type) && !/charset=(?!"?utf-8)/i.test(type)

/** Rules for a host that sends the files itself: what neither a file's name nor the host's other rules give it. */
export function endpointRules(
  endpoints: EndpointHeaders,
  rules: readonly FileRule[] = [],
): (FileRule & Required<HeaderRule>)[] {
  return Object.entries(endpoints).flatMap(([file, headers]) => {
    const path = fileAddress(file)
    const said = resolveHeaders(rules, path)
    const set = Object.entries(headers).filter(([name, value]) =>
      name === 'content-type' ? !toldByName(file, value) : said.get(name) !== value,
    )
    if (set.length === 0) return []
    return [{ path, exact: true, set: Object.fromEntries(set), remove: [] }]
  })
}

/** The endpoints a build prerendered, as its `serve.json` in `serverDir` has them. */
export function builtEndpoints(serverDir: string): EndpointHeaders {
  const file = join(serverDir, 'serve.json')
  if (!existsSync(file)) return {}
  const options: ServeOptions = JSON.parse(readFileSync(file, 'utf8'))
  return options.static?.endpoints ?? {}
}

/**
 * The options of a start file, as code: the build's own (`serveOptions`, which the file imports), the client files in
 * `dir` (an expression), and what the prerendered endpoints among them answered with.
 */
export function startOptions(serverEntry: string, dir: string): string {
  const endpoints = JSON.stringify(builtEndpoints(dirname(serverEntry)))
  return `{ ...serveOptions, static: { ...serveOptions.static, dir: ${dir}, endpoints: ${endpoints} } }`
}

/** Notes the endpoints in `serve.json`, which Fyrqo's servers and `fyrqo preview` read. */
export function noteEndpoints(serverDir: string, endpoints: EndpointHeaders): void {
  const file = join(serverDir, 'serve.json')
  if (!existsSync(file)) return
  const options: ServeOptions = JSON.parse(readFileSync(file, 'utf8'))
  writeFileSync(file, JSON.stringify({ ...options, static: { ...options.static, endpoints } }))
}
