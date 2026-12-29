/**
 * The files that a server in Duoryn sends itself (RFC 0046). It learns from this table, which the process beside it
 * writes at the start, which there are and what headers each has. The headers are those of `serveStatic`, asked for each
 * file once, so there is one place that knows the rules. The pages and the answers of endpoints that the build has made
 * stand there too, by their address: the program knows whether a request says more than that, such as a language. What
 * needs more goes to the JavaScript as before: ranges, other forms of an address, and files that came later.
 */
import { readdirSync } from 'node:fs'
import { extname, join, relative, sep } from 'node:path'
import { INDEX_FILE, STATIC_HTML_EXTENSION } from '#config/defaults'
import { fileEtag } from '#config/download'
import { slashHref } from '#config/paths'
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

/** The files whose names are written in one way only. */
function* plainNames(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const name = `/${relative(dir, join(entry.parentPath, entry.name)).replaceAll(sep, '/')}`
    const plain = /^[\w./~@+-]+$/.test(name) && !name.includes('/.')
    if (entry.isFile() && plain) yield name
  }
}

/** The address of a file in a request, and how the table says it, or `undefined` for one that the program can't send. */
function entryOf(
  name: string,
  { endpoints = {}, index = INDEX_FILE, htmlExtension = STATIC_HTML_EXTENSION }: StaticOptions,
): { address: string; entry: string } | undefined {
  const ending = extname(name)
  // The answer of an endpoint. Without an ending there could be a page of the same name.
  if (Object.hasOwn(endpoints, name))
    return ending && ending !== '.html' ? { address: name, entry: `>${name} ${name}` } : undefined
  if (ending !== '.html')
    return ending && ending !== '.htm' ? { address: name, entry: name } : undefined
  const address = name === `/${index}` ? '/' : htmlExtension && name.slice(0, -ending.length)
  const isIndex = address !== '/' && index && name.endsWith(`/${index}`)
  // An address with an ending is the file's of that name: `/a.b` never finds `a.b.html`.
  return address && !isIndex && !extname(address)
    ? { address, entry: `>${address} ${name}` }
    : undefined
}

/** With `trailingSlash: 'always'` a page is at the address with the slash. */
function slashed<E extends { address: string; entry: string }>(
  file: E | undefined,
  { trailingSlash: mode }: StaticOptions,
): E | undefined {
  if (!file || extname(file.address)) return file
  const address = slashHref(file.address, mode)
  return { ...file, address, entry: file.entry.replace(file.address, () => address) }
}

/** The headers of a file as lines, or `undefined` when the program can't make them. */
async function linesOf(
  name: string,
  options: StaticOptions,
  locale?: string,
): Promise<string | undefined> {
  const request = new Request(`http://localhost${name}`)
  const answer = await serveStatic(request, options, sample, (path) => ({
    path,
    ...(locale ? { locale } : {}),
  }))
  if (answer?.status !== 200) return undefined
  const { headers } = answer
  // A rule of the config may have replaced them.
  const tag = locale ? TAG.replace(/"$/, `-${locale}"`) : TAG
  if (![null, tag].includes(headers.get('etag'))) return undefined
  if (![null, DATE].includes(headers.get('last-modified'))) return undefined
  headers.delete('content-length')
  return [...headers]
    .map(
      ([key, value]) =>
        `${key}: ${key === 'etag' ? (locale ?? '') : key === 'last-modified' ? '' : value}\n`,
    )
    .join('')
}

/**
 * A page's file in a language that its address does not name (`/about.es.html`, for `/about`). The program looks for it
 * at `/about?es`, which is no path that a request can have.
 */
function besideOf(name: string, options: StaticOptions, languages: readonly string[]) {
  const { index = INDEX_FILE, htmlExtension = STATIC_HTML_EXTENSION } = options
  const locale = languages.find((code) => name.endsWith(`.${code}.html`))
  if (!locale || !htmlExtension) return undefined
  const path = name.slice(0, -`.${locale}.html`.length)
  const address = `${path}.html` === `/${index}` ? '/' : path
  return { address, entry: `>${address}?${locale} ${name}`, locale }
}

/**
 * The table: the lines of some headers, and then the names of the files that have them, again and again. What the build
 * has made of a route stands behind a `>`, with its address and its file. `languages`: those whose pages have a file beside
 * that of the source.
 */
export async function fileTable(
  options: StaticOptions,
  languages: readonly string[] = [],
): Promise<string> {
  const { dir } = options
  if (!dir) return ''
  const sets = new Map<string, string[]>()
  for (const name of plainNames(dir)) {
    const said = besideOf(name, options, languages)
    const file = slashed(said ?? entryOf(name, options), options)
    if (!file) continue
    const lines = await linesOf(file.address, options, said?.locale)
    if (lines === undefined) continue
    const names = sets.get(lines)
    if (names) names.push(file.entry)
    else sets.set(lines, [file.entry])
  }
  return [...sets].map(([lines, names]) => `${lines}${names.join('\n')}\n`).join('')
}
