import { json, type RequestContext } from 'fyrqo/server'

interface Link {
  next: Link | null
}

/** A list of `n` links, made without a function that calls itself. */
const chain = (n: number): Link | null =>
  'x'
    .repeat(n)
    .split('x')
    .slice(1)
    .reduce((next: Link | null) => ({ next }), null)
const size = (link: Link | null): number => (link === null ? 0 : 1 + size(link.next))
const sum = (n: number): number => (n === 0 ? 0 : n + sum(n - 1))
const even = (n: number): boolean => n === 0 || odd(n - 1)
const odd = (n: number): boolean => n !== 0 && even(n - 1)
const endless = (n: number): number => endless(n + 1) + 1
const ping = (n: number): number => pong(n) + 1
const pong = (n: number): number => ping(n) + 1
/** Its parameter's default calls it again, before its own first line runs. */
const later = (n: number, rest: number = later(n + 1)): number => n + rest

interface Folder {
  name: string
  folders: Folder[]
}

/** An async function that awaits itself, as one that reads folders from a store does. */
async function folder(name: string, depth: number): Promise<Folder> {
  if (depth === 0) return { name, folders: [] }
  return {
    name,
    folders: [await folder(`${name}/a`, depth - 1), await folder(`${name}/b`, depth - 1)],
  }
}
const drop = async (n: number): Promise<number> => (await drop(n + 1)) + 1

/**
 * GET /api/semantics/deep: functions that call themselves, and data that holds itself many times over. One that never
 * ends is a `RangeError` for this request, and the server goes on: a 500 with `?throw`, `?later` and `?drop`.
 */
export async function GET(ctx: RequestContext) {
  if (ctx.url.searchParams.get('throw') !== null) return json(endless(0))
  if (ctx.url.searchParams.get('later') !== null) return json(later(0))
  if (ctx.url.searchParams.get('drop') !== null) return json(await drop(0))
  const caught: string[] = [0, 1, 2].map((which) => {
    try {
      return String(which === 0 ? endless(0) : which === 1 ? ping(0) : later(0))
    } catch (e) {
      return (e as Error).name
    }
  })
  // As deep as a Worker's small stack goes, and data nested far deeper than any stack: made, and dropped.
  const links = chain(300)
  return json({
    caught,
    sum: sum(1000),
    even: [even(1000), odd(1000)],
    size: size(links),
    text: JSON.stringify(links).length,
    back: size(JSON.parse(JSON.stringify(links))),
    made: chain(100_000) !== null,
    links: chain(50),
    folder: await folder('src', 3),
  })
}
