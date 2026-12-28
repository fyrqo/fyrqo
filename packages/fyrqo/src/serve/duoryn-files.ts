/**
 * The files that a server in Duoryn sends itself (RFC 0046). It learns from this table, which the process beside it
 * writes at the start, which there are and what headers each has. The headers are those of `serveStatic`, asked for each
 * file once, so there is one place that knows the rules. What needs more than a name goes to the JavaScript as before:
 * pages, which have languages and lists of routes, ranges, and files that came later.
 */
import { readdirSync } from 'node:fs'
import { extname, join, relative, sep } from 'node:path'
import { fileEtag } from '#config/download'
import type { StaticOptions } from '#spec'
import type { Files } from './files.ts'
import { serveStatic } from './static.ts'

/** Size and date are the program's to look at, for each request. */
const SAMPLE = { size: 1, mtimeMs: 0 }
const sample: Files = {
  stat: () => Promise.resolve(SAMPLE),
  open: () => ({ ...SAMPLE, body: () => '', close() {} }),
}
const TAG = fileEtag(SAMPLE.size, SAMPLE.mtimeMs)
const DATE = new Date(SAMPLE.mtimeMs).toUTCString()

/** The names of files whose address is written in one way only, and is no page's. */
function* plainNames(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const name = `/${relative(dir, join(entry.parentPath, entry.name)).replaceAll(sep, '/')}`
    const plain = /^[\w./~@+-]+$/.test(name) && !name.includes('/.')
    if (entry.isFile() && plain && !['', '.html', '.htm'].includes(extname(name))) yield name
  }
}

/** The headers of a file as lines, or `undefined` when the program can't make them. */
async function linesOf(name: string, options: StaticOptions): Promise<string | undefined> {
  const request = new Request(`http://localhost${name}`)
  const answer = await serveStatic(request, options, sample)
  if (answer?.status !== 200) return undefined
  const { headers } = answer
  // A rule of the config may have replaced them.
  if (![null, TAG].includes(headers.get('etag'))) return undefined
  if (![null, DATE].includes(headers.get('last-modified'))) return undefined
  headers.delete('content-length')
  return [...headers]
    .map(([key, value]) => `${key}: ${['etag', 'last-modified'].includes(key) ? '' : value}\n`)
    .join('')
}

/** The table: the lines of some headers, and then the names of the files that have them, again and again. */
export async function fileTable(options: StaticOptions): Promise<string> {
  const { dir, endpoints = {} } = options
  if (!dir) return ''
  const sets = new Map<string, string[]>()
  for (const name of plainNames(dir)) {
    // The answer of an endpoint, made ahead: a route.
    if (Object.hasOwn(endpoints, name)) continue
    const lines = await linesOf(name, options)
    if (lines === undefined) continue
    const names = sets.get(lines)
    if (names) names.push(name)
    else sets.set(lines, [name])
  }
  return [...sets].map(([lines, names]) => `${lines}${names.join('\n')}\n`).join('')
}
