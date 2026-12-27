import { expect, test } from 'bun:test'
import { ErrorBoundary, Suspense } from '#core'
import {
  at,
  c,
  hole,
  put,
  type RenderContext,
  renderToStream,
  renderToStringAsync,
  ssr,
} from '#server/runtime'

/** A part of a page. `id` names it in what it shows, and in the list of what was called. */
type Part =
  | { kind: 'text' | 'fails' | 'waits'; id: number }
  | {
      kind: 'list' | 'calls' | 'asks' | 'boundary' | 'region' | 'swallows'
      id: number
      kids: Part[]
    }

const KINDS = ['list', 'calls', 'asks', 'boundary', 'region', 'swallows'] as const
const ENDS = ['text', 'text', 'fails', 'waits'] as const

/** Numbers that look random and are the same for the same seed. */
function numbers(seed: number): (below: number) => number {
  let a = seed
  return (below) => {
    a = (a * 1103515245 + 12345) % 2147483648
    return Math.floor((a / 2147483648) * below)
  }
}

function grow(next: (below: number) => number, depth: number, ids: { last: number }): Part {
  const id = ++ids.last
  if (depth === 0 || next(4) === 0) return { kind: ENDS[next(ENDS.length)] ?? 'text', id }
  const kids = Array.from({ length: 1 + next(3) }, () => grow(next, depth - 1, ids))
  return { kind: KINDS[next(KINDS.length)] ?? 'list', id, kids }
}

/** Waits for a number of steps and not by the clock, so that parts are ready in the same order each time. */
async function later(value: string, steps: number): Promise<string> {
  for (let i = 0; i <= steps * 40; i++) await null
  return value
}

/** Draws `page` with `child` around the code of each dynamic child; the HTML, or the error, and what was called. */
async function draw(page: Part, child: (read: () => unknown) => string): Promise<unknown> {
  const calls: string[] = []
  const element = (tag: string, kids: Part[]): unknown =>
    ssr(`<${tag}>${kids.map((kid) => child(() => show(kid))).join('')}</${tag}>`)
  const show = (part: Part): unknown => {
    const { id } = part
    const called = (): void => void calls.push(`${part.kind} ${id}`)
    switch (part.kind) {
      case 'text':
        return `<${id}>`
      case 'fails':
        throw new Error(`failed ${id}`)
      case 'waits':
        return c(async () => {
          called()
          return later(`late ${id}`, id % 3)
        }, {})
      case 'list':
        return part.kids.map((kid) => element('li', [kid]))
      case 'calls':
        return c(() => element('div', part.kids), {})
      case 'asks':
        return c(async () => {
          called()
          await later('', id % 2)
          return element('main', part.kids)
        }, {})
      case 'boundary':
        return c(ErrorBoundary, {
          fallback: (e: unknown) => String(e) as never,
          get children() {
            return element('b', part.kids) as never
          },
        })
      case 'region':
        return c(Suspense, {
          fallback: '...' as never,
          get children() {
            return element('i', part.kids) as never
          },
        })
      case 'swallows':
        // The app's own `try`: what follows in the same component keeps its place.
        return c(() => {
          let first: unknown
          try {
            first = element('p', part.kids)
          } catch {
            first = 'swallowed'
          }
          return ssr(`<u>${child(() => first)}${child(() => show({ kind: 'waits', id: -id }))}</u>`)
        }, {})
    }
  }
  const ctx: RenderContext = { resolveIsland: () => undefined, islands: [], dev: false }
  try {
    const stream = await renderToStream(() => element('body', [page]), ctx, { onError: () => {} })
    const chunks: string[] = []
    for await (const chunk of stream.chunks()) chunks.push(chunk)
    // A copy: a part that the page did not wait for goes on, and calls others.
    return { shell: stream.shell, chunks: chunks.sort(), calls: [...calls].sort() }
  } catch (e) {
    return String(e)
  }
}

test('a value read in its place shows what one in a function shows, and calls each part as often', async () => {
  let whole = 0
  for (let seed = 1; seed <= 1000; seed++) {
    const page = grow(numbers(seed), 4, { last: 0 })
    const inFunctions = await draw(page, (read) => hole(read))
    const inPlaces = await draw(page, (read) => put(at(), read()))
    expect(inPlaces, `seed ${seed}`).toEqual(inFunctions)
    if (typeof inPlaces === 'object') whole++
  }
  // Pages that fail as a whole prove little.
  expect(whole).toBeGreaterThan(250)
}, 60_000)

test('a value that fails leaves nothing behind, also after an `await`', async () => {
  const ctx = (): RenderContext => ({ resolveIsland: () => undefined, islands: [], dev: false })
  const fails = (): string => {
    throw new Error('failed')
  }
  const draws = (): string => put(at(), put(at(), fails()))
  let first = -1
  const look = (): string => {
    first = at()
    return put(first, '')
  }
  await renderToStringAsync(look, ctx())
  const before = first
  expect(before).toBeGreaterThanOrEqual(0)
  for (let i = 0; i < 20; i++) {
    await expect(renderToStringAsync(() => c(draws, {}), ctx())).rejects.toThrow('failed')
    const late = async (): Promise<string> => {
      await null
      return draws()
    }
    await expect(renderToStringAsync(() => c(late, {}), ctx())).rejects.toThrow('failed')
  }
  await renderToStringAsync(look, ctx())
  expect(first).toBe(before)
})
