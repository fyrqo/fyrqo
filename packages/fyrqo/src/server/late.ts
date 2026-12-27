import type { Owner } from '#core/reactive'

/**
 * What waits in the markup that an async component returns after an `await`. No render pass is active then, so nothing
 * could wait for it there: its place in the HTML is kept by a mark, and the pass that shows the markup renders it.
 */
export interface LateValue {
  value: unknown
  /** What it stands in, as it is when the markup is made: an island, a `<select>`, a `<textarea>`, contexts. */
  marks: boolean
  depth: number
  selection: Set<string> | undefined
  owner: Owner | null
}

/** The values of one render that came late, and the mark of their places: no text of an app can hold it by chance. */
export interface LateValues {
  mark: string
  values: LateValue[]
}

/** A component that needs a render pass (`<Suspense>`, `<Await>`, `<ErrorBoundary>`), or an island around such a one. */
export class Late {
  readonly render: () => unknown
  constructor(render: () => unknown) {
    this.render = render
  }
}

/** Whether a place was ever kept: in most apps none is, and no HTML is searched for one. */
let kept = false

/** Keeps a place for `late` in the HTML that is being made. */
export function keepPlace(holder: { late?: LateValues }, late: LateValue): string {
  kept = true
  holder.late ??= { mark: `fyrqo-late-${crypto.randomUUID()}-`, values: [] }
  return `${holder.late.mark}${holder.late.values.push(late) - 1};`
}

/** `html` with what `show` gives for each value that came late. */
export function fillPlaces(
  html: string,
  late: LateValues | undefined,
  show: (late: LateValue) => string,
): string {
  if (!late || !html.includes(late.mark)) return html
  const [start = '', ...rest] = html.split(late.mark)
  let out = start
  for (const part of rest) {
    const end = part.indexOf(';')
    const value = late.values[Number(part.slice(0, end))]
    out += (value ? show(value) : '') + part.slice(end + 1)
  }
  return out
}

/** `html` without the places of what is still to come: nobody would fill them. */
export const dropPlaces = (html: string): string =>
  kept && html.includes('fyrqo-late-') ? html.replace(/fyrqo-late-[\da-f-]{36}-\d+;/g, '') : html

const AsyncFunction = (async () => {}).constructor

/** An `async` function. What it returns is made once, so nothing in it may be drawn as this one pass sees it. */
export const isAsync = (fn: unknown): boolean => fn instanceof AsyncFunction
