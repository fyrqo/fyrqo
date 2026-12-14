/**
 * `FromSchema<S>`: the TS type of a JSON Schema written `as const` (or TypeBox's, which carries its own `static`).
 * Covers what request input uses: `type` (one or a list), `properties` with `required`, `additionalProperties`,
 * `items`, `prefixItems`, `enum`, `const`, `anyOf`, `oneOf`, `allOf` and `nullable` types. Anything else is
 * `unknown`, never a wrong type.
 */

type Json = { readonly [k: string]: unknown }

type Simplify<T> = { [K in keyof T]: T[K] } & {}

type UnionToIntersection<U> = (U extends unknown ? (u: U) => void : never) extends (
  u: infer I,
) => void
  ? I
  : never

type Primitive<T> = T extends 'string'
  ? string
  : T extends 'number' | 'integer'
    ? number
    : T extends 'boolean'
      ? boolean
      : T extends 'null'
        ? null
        : never

type RequiredKeys<S> = S extends { readonly required: readonly (infer K)[] } ? K & string : never

type Props<S> = S extends { readonly properties: infer P extends Json }
  ? Simplify<
      { -readonly [K in keyof P as K extends RequiredKeys<S> ? K : never]: FromSchema<P[K]> } & {
        -readonly [K in keyof P as K extends RequiredKeys<S> ? never : K]?: FromSchema<P[K]>
      }
    >
  : unknown

type Extra<S> = S extends { readonly additionalProperties: infer A }
  ? A extends false
    ? unknown
    : A extends Json
      ? { [key: string]: FromSchema<A> }
      : { [key: string]: unknown }
  : S extends { readonly properties: Json }
    ? unknown
    : { [key: string]: unknown }

type ObjectOf<S> = Simplify<Props<S> & Extra<S>>

type Tuple<T> = T extends readonly [infer H, ...infer R] ? [FromSchema<H>, ...Tuple<R>] : []

type ArrayOf<S> = S extends { readonly prefixItems: infer P extends readonly unknown[] }
  ? Tuple<P>
  : S extends { readonly items: infer I }
    ? FromSchema<I>[]
    : unknown[]

type OfType<S, T> = T extends 'object' ? ObjectOf<S> : T extends 'array' ? ArrayOf<S> : Primitive<T>

type Typed<S> = S extends { readonly type: infer T }
  ? T extends readonly (infer U)[]
    ? OfType<S, U>
    : OfType<S, T>
  : S extends { readonly properties: Json }
    ? ObjectOf<S>
    : unknown

/** The TS type a JSON Schema describes. */
export type FromSchema<S> = S extends { readonly static: infer T }
  ? T
  : S extends { readonly const: infer C }
    ? C
    : S extends { readonly enum: readonly (infer E)[] }
      ? E
      : S extends { readonly anyOf: readonly (infer A)[] }
        ? FromSchema<A>
        : S extends { readonly oneOf: readonly (infer A)[] }
          ? FromSchema<A>
          : S extends { readonly allOf: infer A extends readonly unknown[] }
            ? Simplify<UnionToIntersection<FromSchema<A[number]>>>
            : S extends Json
              ? Typed<S>
              : unknown
