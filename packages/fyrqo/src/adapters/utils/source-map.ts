/** The source map of the file that runs. It is bundled from `server/app.js`, which has a map of its own. */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { SOURCEMAP_DIR } from '#config/defaults'
import { realPath } from '#config/fs'
import { isRecord } from '#config/guards'

/** One place: the column in the made file, then source, line and column there, and a name. All count from 0. */
type Segment = readonly number[]

const DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const VALUES = new Map([...DIGITS].map((digit, value) => [digit, value]))
/** A digit holds five bits of a number. This one says that more follow. */
const MORE = 32

/** The segments of each line. A number in the text is the difference to the one before it in the same field. */
function decode(mappings: string): Segment[][] {
  const last = [0, 0, 0, 0, 0]
  return mappings.split(';').map((line) => {
    last[0] = 0
    return line.split(',').flatMap((text) => {
      const segment: number[] = []
      let value = 0
      let unit = 1
      for (const digit of text) {
        const bits = VALUES.get(digit) ?? 0
        value += (bits % MORE) * unit
        unit *= MORE
        if (bits >= MORE) continue
        const field = segment.length
        const now = (last[field] ?? 0) + (value % 2 ? -1 : 1) * Math.floor(value / 2)
        last[field] = now
        segment.push(now)
        value = 0
        unit = 1
      }
      return segment.length > 0 ? [segment] : []
    })
  })
}

function digits(n: number): string {
  let text = ''
  let rest = n < 0 ? -n * 2 + 1 : n * 2
  do {
    const bits = rest % MORE
    rest = Math.floor(rest / MORE)
    text += DIGITS[rest > 0 ? bits + MORE : bits]
  } while (rest > 0)
  return text
}

function encode(lines: readonly (readonly Segment[])[]): string {
  const last = [0, 0, 0, 0, 0]
  const written = (segment: Segment): string => {
    const text = segment.map((value, field) => digits(value - (last[field] ?? 0)))
    for (const [field, value] of segment.entries()) last[field] = value
    return text.join('')
  }
  return lines
    .map((line) => {
      last[0] = 0
      return line.map(written).join(',')
    })
    .join(';')
}

/** The last segment of a line that begins at `column` or before it. */
function segmentAt(line: readonly Segment[], column: number): Segment {
  let from = 0
  let to = line.length
  while (from < to) {
    const middle = Math.floor((from + to) / 2)
    if ((line[middle]?.[0] ?? 0) <= column) from = middle + 1
    else to = middle
  }
  return line[from - 1] ?? []
}

/** The parts of a source map (version 3) this reads. `sources` are absolute paths here. */
interface SourceMap {
  sources: string[]
  sourcesContent: (string | null)[]
  names: string[]
  mappings: string
}

/**
 * The map of a file that was made of another made file: `outer` leads to that one, its source with the number `made`,
 * and `inner` from there to what was written.
 */
export function joinMaps(outer: SourceMap, made: number, inner: SourceMap): SourceMap {
  const lines = decode(inner.mappings)
  const segment = (own: Segment): Segment => {
    const [column = 0, source, line = 0, place = 0] = own
    if (source !== made) return own
    const [, from, ...rest] = segmentAt(lines[line] ?? [], place)
    // The bundler's own code: it leads nowhere.
    if (from === undefined) return [column]
    const [row = 0, at = 0, name] = rest
    const named = name === undefined ? [] : [name + outer.names.length]
    return [column, from + outer.sources.length, row, at, ...named]
  }
  return {
    sources: [...outer.sources, ...inner.sources],
    // The text of the made file is in no one's interest, and long.
    sourcesContent: [
      ...outer.sourcesContent.map((text, i) => (i === made ? null : text)),
      ...inner.sourcesContent,
    ],
    names: [...outer.names, ...inner.names],
    mappings: encode(decode(outer.mappings).map((line) => line.map(segment))),
  }
}

const texts = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : [])

/** The map in `file`, and what else is in it (the id that error reporters match it by). */
function readMap(file: string): SourceMap & { more: Record<string, unknown> } {
  const json: unknown = JSON.parse(readFileSync(file, 'utf8'))
  const { sources, sourcesContent, names, mappings, ...more } = isRecord(json) ? json : {}
  const written = Array.isArray(sourcesContent) ? sourcesContent : []
  const from = dirname(file)
  const paths = texts(sources).map((source) => resolve(from, source))
  return {
    sources: paths,
    sourcesContent: paths.map((_, i) => (typeof written[i] === 'string' ? written[i] : null)),
    names: texts(names),
    mappings: String(mappings ?? ''),
    more,
  }
}

/** The map of the server bundle, when the build writes maps (`sourcemap`). */
export function serverMap(serverEntry: string): string | undefined {
  const file = join(dirname(serverEntry), 'app.js.map')
  return existsSync(file) ? file : undefined
}

/**
 * Makes the map beside `file`, which the bundler wrote, lead to the source. It stays there with `beside`: Bun and Deno
 * read it by themselves for a stack trace, Node with `--enable-source-maps`. Any other file runs on a host that gets
 * its whole folder. Its map goes to `sourcemaps/server/` in the output folder, which is never deployed.
 */
export function finishMap(outDir: string, file: string, first: string, beside: boolean): void {
  const own = `${file}.map`
  const outer = readMap(own)
  const bundle = realPath(first.replace(/\.map$/, ''))
  const made = outer.sources.findIndex((source) => realPath(source) === bundle)
  const { sources, ...map } = joinMaps(outer, made, readMap(first))
  const to = beside ? own : join(outDir, SOURCEMAP_DIR, 'server', basename(own))
  const text = JSON.stringify({
    ...outer.more,
    sources: sources.map((source) => relative(dirname(to), source).replaceAll('\\', '/')),
    ...map,
  })
  if (!beside) rmSync(own)
  mkdirSync(dirname(to), { recursive: true })
  writeFileSync(to, text)
}
