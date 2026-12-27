/**
 * Schemas from any source (RFC 0021): Fyrqo's `s.*`, any Standard Schema (Zod, Valibot, ArkType, Effect Schema),
 * JSON Schema (TypeBox, a generated file, a plain object), or `type<T>()`. Each resolves once to what validation,
 * the OpenAPI document and the Rust runtime need.
 */
import { SCHEMA_MAX_DEPTH, SCHEMA_MAX_ISSUES, SCHEMA_SAMPLE } from '#config/defaults-schema'
import type { StandardIssue, StandardSchemaV1 } from '#config/standard-schema'
import { dataOf } from '#router/answers'
import { convert } from './convert.ts'
import type { FromSchema } from './from-schema.ts'
import { checkRules, schemaRules } from './rules.ts'
import { built, type Infer, type JsonSchema, type Schema } from './schema.ts'
import { type Issue, scan, validate } from './validate.ts'

/** What a schema can be given as, wherever one goes. */
export type SchemaSource = Schema<unknown> | StandardSchemaV1 | JsonSchemaSource

/** A JSON Schema object: TypeBox's, a generated file's, or written by hand (`as const` for its type). */
export interface JsonSchemaSource {
  readonly [keyword: string]: unknown
}

/** The type a source accepts after parsing: `s.*` with its defaults, a Standard Schema's output, a JSON Schema's. */
export type InferSource<S> =
  S extends Schema<unknown>
    ? Infer<S>
    : S extends {
          readonly '~standard': { readonly types?: { readonly output: infer O } | undefined }
        }
      ? O
      : S extends JsonSchemaSource
        ? FromSchema<S>
        : unknown

/** The type a source accepts before parsing (a form's fields): `s.*`'s, a Standard Schema's input, a JSON Schema's. */
export type InferInput<S> =
  S extends Schema<infer T>
    ? T
    : S extends {
          readonly '~standard': { readonly types?: { readonly input: infer I } | undefined }
        }
      ? I
      : S extends JsonSchemaSource
        ? FromSchema<S>
        : unknown

/** Where a source's JSON Schema came from; `none` when it has none (validation only). */
export type JsonSchemaOrigin = 'fyrqo' | 'json-schema' | 'standard' | 'converter' | 'none'

/** What the check of a value gives: the value as the app takes it, and what was wrong with it. */
export interface Checked {
  value: unknown
  issues: Issue[]
}

/** A source, resolved once: its JSON Schema (when it has one) and how it validates. */
export interface Resolved {
  json: JsonSchema | undefined
  origin: JsonSchemaOrigin
  /**
   * Validates `value`; issue paths start with `at` (`/body`). `strings`: the values are form or query strings,
   * coerced by the JSON Schema first (`"5"` to `5` where it wants a number) when there is one. `large`: there may be
   * very many values.
   */
  check(value: unknown, at: string, strings: boolean, large?: boolean): Checked | Promise<Checked>
  /** Whether a missing value (`undefined`) is accepted: `.optional()`, or a library schema that takes it. */
  optional(): boolean
}

/** `type<T>()`: a type with no validation, for trusted input (Kysely or plain SQL types). */
export interface TypeOnly<T> extends StandardSchemaV1<T> {
  readonly '~typeOnly': true
}

/** A type for `route()`, `search` and the rest, with no validation: the input is trusted, and documented as `{}`. */
export function type<T>(): TypeOnly<T> {
  return {
    '~typeOnly': true,
    '~standard': { version: 1, vendor: 'fyrqo', validate: (value) => ({ value: value as T }) },
  }
}

/** Turns a schema of another library into JSON Schema (`api.toJsonSchema`); `undefined` when it can't. */
export type JsonSchemaConverter = (schema: unknown) => JsonSchema | undefined

let converter: JsonSchemaConverter | undefined

/** Registers the app's converter (`api.toJsonSchema` in the config), asked after the source's own JSON Schema. */
export function useJsonSchemaConverter(fn: JsonSchemaConverter | undefined): void {
  converter = fn
  resolved = new WeakMap()
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

const isFyrqo = (v: unknown): v is Schema<unknown> =>
  isObject(v) &&
  typeof v.toJsonSchema === 'function' &&
  isObject(v['~standard']) &&
  v['~standard'].vendor === 'fyrqo'

const isStandard = (v: unknown): v is StandardSchemaV1 =>
  (isObject(v) || typeof v === 'function') && hasValidator(Reflect.get(v, '~standard'))

const hasValidator = (standard: unknown) =>
  isObject(standard) && typeof standard.validate === 'function'

/**
 * Standard JSON Schema (https://standardschema.dev): `~standard.jsonSchema.input({ target })`, where the library
 * implements it (Zod 4, ArkType). The input side: what a request may send.
 */
function standardJson(v: StandardSchemaV1): JsonSchema | undefined {
  const std: unknown = v['~standard']
  const js = isObject(std) ? std.jsonSchema : undefined
  const input = isObject(js) ? js.input : undefined
  if (typeof input !== 'function') return undefined
  try {
    const out: unknown = Reflect.apply(input, js, [{ target: 'draft-2020-12' }])
    return isObject(out) ? out : undefined
  } catch {
    // A rule with no JSON Schema form: the library validates, the document says nothing.
    return undefined
  }
}

const keysOf = (issue: StandardIssue): string[] =>
  (issue.path ?? []).map((p) => String(isObject(p) ? p.key : p))

/** JSON Pointer from a Standard Schema issue path. */
const pointer = (at: string, issue: StandardIssue): string =>
  at +
  keysOf(issue)
    .map((k) => `/${k.replaceAll('~', '~0').replaceAll('/', '~1')}`)
    .join('')

/** A value with some of the items of each long list, one picked at random from each stretch of it. */
function sampled(value: unknown, depth = 0): unknown {
  if (!isObject(value) || depth > SCHEMA_MAX_DEPTH) return value
  const inner = (x: unknown): unknown => sampled(x, depth + 1)
  if (!Array.isArray(value))
    return Object.fromEntries(Object.entries(value).map(([k, x]) => [k, inner(x)]))
  const stretch = value.length / SCHEMA_SAMPLE
  if (stretch <= 1) return value.map(inner)
  const pick = (_: unknown, i: number) => inner(value[Math.floor((i + Math.random()) * stretch)])
  return Array.from({ length: SCHEMA_SAMPLE }, pick)
}

/** The JSON Schemas of libraries. On the TS runtime they describe a schema and never judge a value. */
const libraries = new WeakSet<object>()
/** Whether a library checks the values of a resolved JSON Schema on the TS runtime. */
export const checkedByLibrary = (json: object): boolean => libraries.has(json)

let resolved = new WeakMap<object, Resolved>()

/** A source's JSON Schema and validator, worked out once per source. */
export function resolveSchema(source: SchemaSource | object): Resolved {
  const hit = resolved.get(source)
  if (hit) return hit
  const out = resolveUncached(source)
  resolved.set(source, out)
  return out
}

function resolveUncached(source: SchemaSource | object): Resolved {
  if (isFyrqo(source)) {
    const json = built(source)
    return {
      json,
      origin: 'fyrqo',
      check: (value, at, strings) => validate(json, value, at, strings),
      optional: () => source.isOptional,
    }
  }
  if (isStandard(source)) {
    const typeOnly = Reflect.get(source, '~typeOnly') === true
    const standard = typeOnly ? undefined : standardJson(source)
    const json = typeOnly ? undefined : (standard ?? converter?.(source))
    if (json) libraries.add(json)
    const origin: JsonSchemaOrigin =
      json === undefined ? 'none' : standard ? 'standard' : 'converter'
    /** What the library says about a value. `about`: only the issues at these places. */
    const library = async (
      value: unknown,
      at: string,
      about?: ReadonlySet<string>,
    ): Promise<Checked> => {
      const r = await source['~standard'].validate(value)
      if (!r.issues) return { value: dataOf(r.value), issues: [] }
      const issues: Issue[] = []
      for (const issue of r.issues) {
        if (issues.length >= SCHEMA_MAX_ISSUES) break
        if (!about || about.has([at, ...keysOf(issue)].join('/')))
          issues.push({ path: pointer(at, issue), message: issue.message })
      }
      return { value, issues }
    }
    const rules = json && schemaRules(json)
    // A rule the scan does not know may be the one that says what a text means.
    const scans = rules?.problems.every((p) => p.unknown)
    // Form and query strings are converted by the library's JSON Schema, so `?page=2` reaches a `number` as one. The
    // library checks every value itself, so a rule in there that Fyrqo does not know refuses nothing.
    const text = (json: JsonSchema, value: unknown, at: string) => {
      const first = scans ? scan(json, json, value, at) : undefined
      if (first?.issues.length === 0) return library(first.value, at)
      // Enough is wrong already. A library may collect an issue for each of a million values.
      if (first && first.issues.length >= SCHEMA_MAX_ISSUES) return first
      const { value: converted, left } = convert(json, value, at)
      if (left.length >= SCHEMA_MAX_ISSUES) return { value, issues: left }
      return library(converted, at).then((r) =>
        r.issues.length ? r : { value: r.value, issues: left },
      )
    }
    // A library makes an issue for each wrong value, and a body of a few MiB has room for millions: seconds, and
    // memory by the gigabyte. So where a sample says that many are wrong, the library first gets the part up to the
    // hundredth that its JSON Schema refuses. If it takes those (`z.coerce`), it gets the whole.
    const inParts = async (json: JsonSchema, value: unknown, at: string) => {
      const wrong = scan(json, json, sampled(value), at, false).issues.length > 0
      const first = wrong && scan(json, json, value, at, false)
      if (first && first.issues.length >= SCHEMA_MAX_ISSUES) {
        const places = new Set(first.issues.map((issue) => issue.path))
        const { issues } = await library(first.value, at, places)
        if (issues.length) return { value, issues }
      }
      return library(value, at)
    }
    const readable = rules?.endless ? undefined : json
    return {
      json,
      origin,
      check: (value, at, strings, large) => {
        if (strings && readable) return text(readable, value, at)
        return large && scans && readable ? inParts(readable, value, at) : library(value, at)
      },
      // Asked once with `undefined`; a library that only answers asynchronously is taken as requiring a value.
      optional: () => {
        const r = source['~standard'].validate(undefined)
        return !(r instanceof Promise) && !r.issues
      },
    }
  }
  const json: JsonSchema = { ...source }
  checkRules(json)
  return {
    json,
    origin: 'json-schema',
    check: (value, at, strings) => validate(json, value, at, strings),
    optional: () => false,
  }
}
