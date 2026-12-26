/**
 * `s`: a small schema builder that emits JSON Schema 2020-12 (the OpenAPI 3.2 dialect) and
 * implements Standard Schema v1. Validation runs on the JSON Schema itself (`validate.ts`),
 * with the same algorithm and messages as the Rust runtime.
 */
import { setField } from '#config/field'
import type { StandardSchemaV1 } from '#config/standard-schema'
import { fileRules } from './upload.ts'
import { type Issue, validate } from './validate.ts'

export type { StandardSchemaV1 }

export type JsonSchema = { [key: string]: unknown }

/**
 * Each schema's JSON Schema (inline, no `$ref`s), built on first use. Schemas never change once made (every method returns a copy), so it
 * is never stale; a WeakMap, so a copy never inherits its original's.
 */
const builtJson = new WeakMap<object, JsonSchema>()
export const built = (schema: Schema<unknown>): JsonSchema => {
  let json = builtJson.get(schema)
  if (!json) {
    json = schema.toJsonSchema()
    builtJson.set(schema, json)
  }
  return json
}

/** Turns a schema into JSON Schema: inline, or hoisting named schemas through `ref`. */
export type Emit = (schema: Schema<unknown>) => JsonSchema

/** Whether `schema` may be missing (`optional()`, `default()`): objects don't require its key. */
const mayBeMissing = <S extends Schema<unknown>>(schema: S): schema is S & { isOptional: true } =>
  schema.isOptional

/** Whether `schema` fills in a missing value (`default()`): objects parse to a set key. */
const fillsIn = <S extends Schema<unknown>>(
  schema: S,
): schema is S & { isOptional: true; readonly hasDefault: true } =>
  schema.isOptional && schema.hasDefault

/**
 * A value's shape: it validates (`parse`, `safeParse`), gives the type (`Infer`), and becomes JSON Schema for the
 * OpenAPI document. Made with `s.string()`, `s.object({ … })` and the others; it is a Standard Schema as well.
 */
export abstract class Schema<T> implements StandardSchemaV1<T> {
  /** Phantom: the TS type this schema accepts. */
  declare readonly _type: T
  protected meta: JsonSchema = {}
  /** Component name (`components.schemas.<name>` in OpenAPI). */
  componentName?: string
  isOptional = false
  /** Whether `default()` gave it a value for when it is missing. */
  get hasDefault(): boolean {
    return 'default' in this.meta
  }

  protected abstract body(emit: Emit): JsonSchema

  /** JSON Schema; named schemas become `$ref`s when `emit` hoists them. */
  toJsonSchema(emit?: Emit): JsonSchema {
    const e: Emit = emit ?? ((s) => s.toJsonSchema())
    return { ...this.body(e), ...this.meta }
  }

  protected clone(patch: (s: this) => void): this {
    const c = Object.assign(Object.create(Object.getPrototypeOf(this)), this) as this
    c.meta = { ...this.meta }
    patch(c)
    return c
  }

  describe(description: string): this {
    return this.clone((s) => {
      s.meta.description = description
    })
  }
  example(value: T): this {
    return this.clone((s) => {
      s.meta.examples = [...((s.meta.examples as unknown[]) ?? []), value]
    })
  }
  /** Used when the value is missing (objects fill it in). */
  default(value: T): Schema<T> & { isOptional: true; readonly hasDefault: true } {
    const withDefault: Schema<T> = this.clone((s) => {
      s.meta.default = value
      s.isOptional = true
    })
    if (fillsIn(withDefault)) return withDefault
    throw new Error('default(): the copy has no default')
  }
  deprecated(): this {
    return this.clone((s) => {
      s.meta.deprecated = true
    })
  }
  /** Lists the schema under `components.schemas.<name>` and refers to it by `$ref`. */
  named(name: string): this {
    return this.clone((s) => {
      s.componentName = name
    })
  }
  optional(): Schema<T | undefined> & { isOptional: true } {
    const optional: Schema<T> = this.clone((s) => {
      s.isOptional = true
    })
    if (mayBeMissing(optional)) return optional
    throw new Error('optional(): the copy is required')
  }
  nullable(
    this: Schema<T> & { isOptional: true; readonly hasDefault: true },
  ): Schema<T | null> & { isOptional: true; readonly hasDefault: true }
  nullable(this: Schema<T> & { isOptional: true }): Schema<T | null> & { isOptional: true }
  nullable(): Schema<T | null>
  nullable(): Schema<T | null> {
    return new NullableSchema(this)
  }

  /** Validates and returns the value (defaults filled in), or throws a `SchemaError`. */
  parse(value: unknown): T {
    const r = validate(built(this), value)
    if (r.issues.length > 0) throw new SchemaError(r.issues)
    return r.value as T
  }

  get '~standard'(): StandardSchemaV1<T>['~standard'] {
    return {
      version: 1,
      vendor: 'fyrqo',
      validate: (value) => {
        const r = validate(built(this), value)
        if (r.issues.length === 0) return { value: r.value as T }
        return {
          issues: r.issues.map((i) => ({
            message: i.message,
            path: i.path.split('/').filter(Boolean),
          })),
        }
      },
    }
  }
}

/** What `parse` throws: every issue found, each with the path of the value it is about. */
export class SchemaError extends Error {
  constructor(readonly issues: Issue[]) {
    super(issues.map((i) => `${i.path || '/'}: ${i.message}`).join('; '))
    this.name = 'SchemaError'
  }
}

class NullableSchema<T> extends Schema<T | null> {
  constructor(private inner: Schema<T>) {
    super()
    this.isOptional = inner.isOptional
  }
  override get hasDefault(): boolean {
    return this.inner.hasDefault || super.hasDefault
  }
  protected body(emit: Emit): JsonSchema {
    const inner = emit(this.inner)
    if (typeof inner.type === 'string' && !inner.$ref && !inner.enum && !('const' in inner))
      return { ...inner, type: [inner.type, 'null'] }
    return {
      anyOf: [inner, { type: 'null' }],
      ...('default' in inner ? { default: inner.default } : {}),
    }
  }
}

/** A string schema with length, format and pattern checks. */
class StringSchema<T extends string = string> extends Schema<T> {
  protected body(): JsonSchema {
    return { type: 'string' }
  }
  private set(key: string, value: unknown): this {
    return this.clone((s) => {
      s.meta[key] = value
    })
  }
  min(n: number): this {
    return this.set('minLength', n)
  }
  max(n: number): this {
    return this.set('maxLength', n)
  }
  length(n: number): this {
    return this.min(n).max(n)
  }
  /**
   * A regular expression the whole value must match (give `^…$` yourself), in the syntax both
   * runtimes compile: no lookaround or backreferences (the build checks).
   */
  pattern(re: string | RegExp): this {
    return this.set('pattern', typeof re === 'string' ? re : re.source)
  }
  format(name: string): this {
    return this.set('format', name)
  }
  email(): this {
    return this.format('email')
  }
  uuid(): this {
    return this.format('uuid')
  }
  url(): this {
    return this.format('uri')
  }
  datetime(): this {
    return this.format('date-time')
  }
  date(): this {
    return this.format('date')
  }
}

/** A number schema with optional integer and range checks. */
class NumberSchema extends Schema<number> {
  private integer = false
  protected body(): JsonSchema {
    return { type: this.integer ? 'integer' : 'number' }
  }
  private set(key: string, value: unknown): this {
    return this.clone((s) => {
      s.meta[key] = value
    })
  }
  int(): this {
    return this.clone((s) => {
      s.integer = true
    })
  }
  min(n: number): this {
    return this.set('minimum', n)
  }
  max(n: number): this {
    return this.set('maximum', n)
  }
  gt(n: number): this {
    return this.set('exclusiveMinimum', n)
  }
  lt(n: number): this {
    return this.set('exclusiveMaximum', n)
  }
}

/** A boolean value from `s.boolean()`. */
class BooleanSchema extends Schema<boolean> {
  protected body(): JsonSchema {
    return { type: 'boolean' }
  }
}

/** The null value, created by `s.null()`. */
class NullSchema extends Schema<null> {
  protected body(): JsonSchema {
    return { type: 'null' }
  }
}

/** Any value without type narrowing, created by `s.unknown()`. */
class UnknownSchema extends Schema<unknown> {
  protected body(): JsonSchema {
    return {}
  }
}

/** A single allowed primitive value, created by `s.literal(value)`. */
class LiteralSchema<T extends string | number | boolean | null> extends Schema<T> {
  constructor(private value: T) {
    super()
  }
  protected body(): JsonSchema {
    // The type says what a text of a form or query stands for: `accept=true` is no `'true'`.
    return { type: this.value === null ? 'null' : typeof this.value, const: this.value }
  }
}

/** A selection of literal strings or numbers, created by `s.enum(values)`. */
class EnumSchema<T extends string | number> extends Schema<T> {
  constructor(private values: readonly T[]) {
    super()
  }
  protected body(): JsonSchema {
    const types = [
      ...new Set(this.values.map((v) => (typeof v === 'number' ? 'number' : 'string'))),
    ]
    return { type: types.length === 1 ? types[0] : types, enum: [...this.values] }
  }
}

/** Array items checked by a single schema, created by `s.array(item)`. */
class ArraySchema<T> extends Schema<T[]> {
  constructor(private items: Schema<T>) {
    super()
  }
  protected body(emit: Emit): JsonSchema {
    return { type: 'array', items: emit(this.items) }
  }
  min(n: number): this {
    return this.clone((s) => {
      s.meta.minItems = n
    })
  }
  max(n: number): this {
    return this.clone((s) => {
      s.meta.maxItems = n
    })
  }
}

type Shape = Record<string, Schema<unknown>>
type OptionalKeys<S extends Shape> = {
  [K in keyof S]: S[K] extends { isOptional: true } ? K : never
}[keyof S]
type Simplify<T> = { [K in keyof T]: T[K] } & {}
export type Infer<S> = S extends Schema<infer T> ? T : never
export type ObjectType<S extends Shape> = Simplify<
  { [K in Exclude<keyof S, OptionalKeys<S>>]: Infer<S[K]> } & {
    [K in OptionalKeys<S>]?: Infer<S[K]>
  }
>
type DefaultKeys<S extends Shape> = {
  [K in keyof S]: S[K] extends { hasDefault: true } ? K : never
}[keyof S]
/** What an object parses to: like `ObjectType`, with keys that have a default always set. */
export type ObjectOutput<S extends Shape> = Simplify<
  { [K in Exclude<keyof S, Exclude<OptionalKeys<S>, DefaultKeys<S>>>]: Infer<S[K]> } & {
    [K in Exclude<OptionalKeys<S>, DefaultKeys<S>>]?: Infer<S[K]>
  }
>

/** The schema `s.object()` returns: an object with a schema for each key. */
export class ObjectSchema<S extends Shape> extends Schema<ObjectType<S>> {
  private extra: boolean | Schema<unknown> = true
  constructor(readonly shape: S) {
    super()
  }
  protected body(emit: Emit): JsonSchema {
    const properties: JsonSchema = {}
    const required: string[] = []
    for (const [k, v] of Object.entries(this.shape)) {
      setField(properties, k, emit(v))
      if (!v.isOptional) required.push(k)
    }
    const out: JsonSchema = { type: 'object', properties }
    if (required.length > 0) out.required = required
    if (this.extra !== true)
      out.additionalProperties = this.extra === false ? false : emit(this.extra)
    return out
  }
  /** Phantom: what parsing returns, keys with a default always set (`ctx.search`). */
  declare readonly '~output': ObjectOutput<S>
  /** Rejects properties not in the shape. */
  strict(): this {
    return this.clone((s) => {
      s.extra = false
    })
  }
}

/** An object with string keys and a schema for every value, from `s.record(value)`. */
class RecordSchema<T> extends Schema<Record<string, T>> {
  constructor(private values: Schema<T>) {
    super()
  }
  protected body(emit: Emit): JsonSchema {
    return { type: 'object', additionalProperties: emit(this.values) }
  }
}

/** One of several alternative schemas, created by `s.union(options)`. */
class UnionSchema<T> extends Schema<T> {
  constructor(private options: Schema<unknown>[]) {
    super()
  }
  protected body(emit: Emit): JsonSchema {
    return { anyOf: this.options.map(emit) }
  }
}

class StreamSchema<T> extends Schema<AsyncIterable<T>> {
  constructor(private event: Schema<T>) {
    super()
  }
  protected body(emit: Emit): JsonSchema {
    return { 'x-fyrqo-stream': emit(this.event) }
  }
}

/** Wraps a JSON Schema written by hand (or from another tool). */
class RawSchema<T> extends Schema<T> {
  constructor(private json: JsonSchema) {
    super()
  }
  protected body(): JsonSchema {
    return { ...this.json }
  }
}

/**
 * The schema builders: `s.string()`, `s.number()`, `s.object({ … })`, `s.array(…)` and the rest.
 *   const Post = s.object({ title: s.string().min(1), tags: s.array(s.string()).optional() })
 */
export const s = {
  /** A multipart field. The server's body limit still applies to the entire form. */
  file: (options: { maxBytes?: number; types?: readonly string[] } = {}): Schema<File> =>
    new RawSchema<File>({ type: 'string', format: 'binary', 'x-fyrqo-file': fileRules(options) }),
  /** A page of items with an opaque cursor, null at the end. */
  page: <T>(items: Schema<T>): Schema<{ items: T[]; next: string | null }> =>
    new ObjectSchema({ items: new ArraySchema(items), next: new StringSchema().nullable() }),
  /** A text/event-stream response with one JSON value per message. */
  stream: <T>(event: Schema<T>): Schema<AsyncIterable<T>> => new StreamSchema(event),
  string: (): StringSchema => new StringSchema(),
  number: (): NumberSchema => new NumberSchema(),
  integer: (): NumberSchema => new NumberSchema().int(),
  boolean: (): BooleanSchema => new BooleanSchema(),
  null: (): NullSchema => new NullSchema(),
  unknown: (): UnknownSchema => new UnknownSchema(),
  literal: <T extends string | number | boolean | null>(value: T): LiteralSchema<T> =>
    new LiteralSchema(value),
  enum: <const T extends string | number>(values: readonly T[]): EnumSchema<T> =>
    new EnumSchema(values),
  array: <T>(items: Schema<T>): ArraySchema<T> => new ArraySchema(items),
  object: <S extends Shape>(shape: S): ObjectSchema<S> => new ObjectSchema(shape),
  record: <T>(values: Schema<T>): RecordSchema<T> => new RecordSchema(values),
  union: <const O extends Schema<unknown>[]>(options: O): UnionSchema<Infer<O[number]>> =>
    new UnionSchema(options),
  json: <T = unknown>(schema: JsonSchema): RawSchema<T> => new RawSchema<T>(schema),
}

// TypeScript must be able to name these when an application emits contract declarations.
export type {
  ArraySchema,
  BooleanSchema,
  EnumSchema,
  LiteralSchema,
  NullSchema,
  NumberSchema,
  RawSchema,
  RecordSchema,
  StringSchema,
  UnionSchema,
  UnknownSchema,
}
