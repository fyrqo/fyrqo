/**
 * A tiny declarative option schema: enough to reject unknown or mistyped options with the exact
 * path, and to generate the options reference in the docs.
 */
export type Spec =
  | { type: 'string' | 'boolean' | 'function' | 'any'; doc?: string; default?: unknown }
  | {
      type: 'number'
      doc?: string
      default?: unknown
      /** The smallest value allowed. */
      min?: number
      /** Whole numbers only. */
      integer?: boolean
    }
  | {
      type: 'enum'
      values: readonly (string | number | boolean | null)[]
      doc?: string
      default?: unknown
    }
  | { type: 'array'; of: Spec; doc?: string; default?: unknown }
  | { type: 'object'; keys: Record<string, Spec>; open?: boolean; doc?: string }
  | { type: 'record'; of: Spec; doc?: string }
  | { type: 'union'; of: Spec[]; doc?: string; default?: unknown }
  /** Any of the above, or `{ dev, preview, production }` of it. */
  | { type: 'env'; of: Spec; doc?: string; default?: unknown }

export interface Issue {
  path: string
  message: string
}

const STAGES = ['dev', 'preview', 'production']

/** A spec as a short type, e.g. `"ts" | "rust"` or `string[]`. */
export function describe(spec: Spec): string {
  switch (spec.type) {
    case 'enum':
      return spec.values.map((v) => JSON.stringify(v)).join(' | ')
    case 'array':
      return `${describe(spec.of)}[]`
    case 'union':
      return [...new Set(spec.of.map(describe))].join(' | ')
    case 'env':
      return `${describe(spec.of)} (or per stage)`
    case 'record':
      return `object of ${describe(spec.of)}`
    default:
      return spec.type
  }
}

/** In how many steps `a` becomes `b`: a letter more, less or another, or two neighbours swapped. */
function distance(a: string, b: string): number {
  let older: number[] = []
  let last = Array.from({ length: b.length + 1 }, (_, i) => i)
  const at = (row: readonly number[], i: number): number => row[i] ?? Number.POSITIVE_INFINITY
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) {
      const swapped = a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]
      row.push(
        Math.min(
          at(last, j) + 1,
          at(row, j - 1) + 1,
          at(last, j - 1) + (a[i - 1] === b[j - 1] ? 0 : 1),
          swapped ? at(older, j - 2) + 1 : Number.POSITIVE_INFINITY,
        ),
      )
    }
    older = last
    last = row
  }
  return at(last, b.length)
}

/** The one of `names` that `name` is meant to be: the nearest within `steps` letters, capitals aside. */
export function nearestName(name: string, names: readonly string[], steps = 2): string | undefined {
  const near = names
    .map((n) => [n, distance(n.toLowerCase(), name.toLowerCase())] as const)
    .filter(([, far]) => far <= steps)
    .sort((a, b) => a[1] - b[1])
  return near[0]?.[0]
}

function check(value: unknown, spec: Spec, path: string, out: Issue[]): void {
  if (value === undefined) return
  const fail = (): void => {
    const got = typeof value === 'number' ? value : (JSON.stringify(value) ?? typeof value)
    out.push({ path, message: `expected ${describe(spec)}, got ${got}` })
  }
  switch (spec.type) {
    case 'any':
      return
    case 'number':
      if (typeof value !== 'number') fail()
      // The built server reads its options as JSON: it would get `null`, and take the default.
      else if (!Number.isFinite(value))
        out.push({ path, message: `expected a number that JSON can hold, got ${value}` })
      else if ((spec.integer && !Number.isInteger(value)) || value < (spec.min ?? -Infinity))
        out.push({
          path,
          message: `expected ${spec.integer ? 'a whole number' : 'a number'}${spec.min === undefined ? '' : ` of at least ${spec.min}`}, got ${value}`,
        })
      return
    case 'string':
    case 'boolean':
    case 'function':
      if (typeof value !== spec.type) fail()
      return
    case 'enum':
      if (!spec.values.includes(value as never)) fail()
      return
    case 'array':
      if (!Array.isArray(value)) {
        fail()
        return
      }
      value.forEach((v, i) => {
        check(v, spec.of, `${path}[${i}]`, out)
      })
      return
    case 'union': {
      for (const s of spec.of) {
        const inner: Issue[] = []
        check(value, s, path, inner)
        if (!inner.length) return
      }
      // Report the closest branch's issues when one has the right shape.
      const objectBranch = spec.of.find((s) => s.type === 'object')
      if (objectBranch && value && typeof value === 'object' && !Array.isArray(value)) {
        check(value, objectBranch, path, out)
        return
      }
      fail()
      return
    }
    case 'env': {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const keys = Object.keys(value)
        if (keys.length && keys.every((k) => STAGES.includes(k))) {
          for (const k of keys)
            check((value as Record<string, unknown>)[k], spec.of, `${path}.${k}`, out)
          return
        }
      }
      check(value, spec.of, path, out)
      return
    }
    case 'record':
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        fail()
        return
      }
      for (const [k, v] of Object.entries(value)) check(v, spec.of, `${path}.${k}`, out)
      return
    case 'object': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        fail()
        return
      }
      for (const [k, v] of Object.entries(value)) {
        const child = spec.keys[k]
        const at = path ? `${path}.${k}` : k
        if (child) check(v, child, at, out)
        else if (!spec.open) {
          const near = nearestName(k, Object.keys(spec.keys))
          out.push({
            path: at,
            message: `unknown option${near ? ` (did you mean "${near}"?)` : ''}`,
          })
        }
      }
    }
  }
}

/** Every problem with `value` against `spec`; empty when it is valid. */
export function validate(value: unknown, spec: Spec, path = ''): Issue[] {
  const out: Issue[] = []
  check(value, spec, path, out)
  return out
}

/** Throws one readable error listing every problem. */
export function assertValid(value: unknown, spec: Spec, what: string): void {
  const issues = validate(value, spec)
  if (!issues.length) return
  const lines = issues.map((i) => `  - ${i.path || '(root)'}: ${i.message}`).join('\n')
  throw new Error(`[fyrqo] Invalid ${what}:\n${lines}`)
}

/** The object whose keys an option has: itself, or the object form of `true | { … }` and of a per-stage value. */
function keyed(spec: Spec): Extract<Spec, { type: 'object' }> | undefined {
  if (spec.type === 'object') return spec
  if (spec.type === 'env') return keyed(spec.of)
  if (spec.type === 'union') {
    // Each object alternative can contribute keys, for instance a local command or HTTPS endpoint.
    const keys = Object.fromEntries(spec.of.flatMap((s) => Object.entries(keyed(s)?.keys ?? {})))
    if (Object.keys(keys).length) return { type: 'object', keys }
  }
  return undefined
}

/**
 * Flattens a schema into `[path, spec]` rows, for generated docs. An option that is an object in one of its forms
 * (`og: true | { … }`) gets a row of its own and one per key.
 */
export function entries(spec: Spec, path = ''): [string, Spec][] {
  const object = keyed(spec)
  if (!object) return [[path, spec]]
  return Object.entries(object.keys).flatMap(([k, s]): [string, Spec][] => {
    const at = path ? `${path}.${k}` : k
    return keyed(s) ? [[at, s], ...entries(s, at)] : [[at, s]]
  })
}
