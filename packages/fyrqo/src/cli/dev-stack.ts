import { SourceMap } from 'node:module'
import { join } from 'node:path'
import { isRecord } from '#config/guards'

export const STACK_PATH = '/__fyrqo/stack'

const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((part) => typeof part === 'string')

/** Resolve locations against Bun's existing inline map. Never read sources referenced by that map. */
export function originalLocations(script: string, frames: string[]): (string | null)[] {
  const marker = '//# sourceMappingURL=data:application/json;base64,'
  const offset = script.lastIndexOf(marker)
  if (offset < 0) return []
  const map: unknown = JSON.parse(
    Buffer.from(script.slice(offset + marker.length).trim(), 'base64').toString(),
  )
  if (
    !isRecord(map) ||
    map.version !== 3 ||
    !strings(map.sources) ||
    typeof map.mappings !== 'string'
  )
    return []
  const parsed = new SourceMap({
    version: 3,
    file: '',
    sourceRoot: '',
    sources: map.sources,
    sourcesContent: [],
    names: strings(map.names) ? map.names : [],
    mappings: map.mappings,
  })
  return frames.map((at) => {
    if (!/^[1-9]\d*:[1-9]\d*$/.test(at)) return null
    const [line, column] = at.split(':').map(Number)
    if (!line || !column || !Number.isSafeInteger(line) || !Number.isSafeInteger(column))
      return null
    const point = parsed.findEntry(line - 1, column - 1)
    if (!('originalSource' in point) || !point.originalSource || point.generatedLine !== line - 1)
      return null
    return `${point.originalSource}:${point.originalLine + 1}:${point.originalColumn + 1}`
  })
}

/** Keep names for exactly the two generations served by dev. Parse nothing until an error occurs. */
export class DevStack {
  private current = new Map<string, string>()
  private previous = new Map<string, string>()

  track(dir: string, files: readonly string[]): void {
    this.previous = this.current
    this.current = new Map()
    for (const file of files) {
      const name = file.replaceAll('\\', '/')
      if (name.endsWith('.js') && !name.split('/').includes('..'))
        this.current.set(`/${name}`, join(dir, file))
    }
  }

  async resolve(request: Request, url: URL): Promise<Response> {
    const key = url.searchParams.get('file') ?? ''
    const file = this.current.get(key) ?? this.previous.get(key)
    if (!file || request.method !== 'GET') return new Response(null, { status: 404 })
    try {
      const points = originalLocations(await Bun.file(file).text(), url.searchParams.getAll('at'))
      return Response.json(points, { headers: { 'cache-control': 'no-store' } })
    } catch {
      // A stale chunk or broken map must not hide the original stack.
      return new Response(null, { status: 404 })
    }
  }
}

/** Sent as source. Send only same-origin script paths and positions, never exception text or query values. */
export async function mapStack(
  stack: string,
  endpoint: string,
  signal: AbortSignal,
): Promise<string> {
  const files = new Map<string, Map<string, string>>()
  const frame = /https?:\/\/[^\s()]+?\.js(?:\?[^\s()]*)?:(\d+):(\d+)/g
  for (const [match, line, column] of stack.matchAll(frame)) {
    try {
      const url = new URL(match.slice(0, match.lastIndexOf(`:${line}:${column}`)))
      if (url.origin !== location.origin) continue
      const file = decodeURIComponent(url.pathname)
      const positions = files.get(file) ?? new Map<string, string>()
      positions.set(match, `${line}:${column}`)
      files.set(file, positions)
    } catch {
      // A stack is user-provided text and may include malformed URLs.
    }
  }
  const resolved = new Map<string, string>()
  for (const [file, positions] of files) {
    if (signal.aborted) break
    const query = new URLSearchParams({ file })
    for (const at of positions.values()) query.append('at', at)
    const url = `${endpoint}${endpoint.includes('?') ? '&' : '?'}${query}`
    const result = await fetch(url, { signal, redirect: 'error' }).catch(() => null)
    if (!result?.ok) continue
    const points: unknown = await result.json().catch(() => null)
    if (!Array.isArray(points)) continue
    let index = 0
    for (const location of positions.keys()) {
      const point: unknown = points[index++]
      if (typeof point === 'string') resolved.set(location, point)
    }
  }
  return stack.replace(frame, (match) => resolved.get(match) ?? match)
}
