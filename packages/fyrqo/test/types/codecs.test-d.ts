// Type tests of body codecs (RFC 0031 §6, RFC 0020): `Codec` from `fyrqo/server`, data
// returned from `route()`, and `codecConformance` from `fyrqo/test/drivers`. Type-checked by `bun run typecheck`.
import { expectTypeOf } from 'bun:test'
import { route } from 'fyrqo/openapi'
import { type Codec, json } from 'fyrqo/server'
import {
  type CodecConformanceOptions,
  type ConformanceCheck,
  codecConformance,
} from 'fyrqo/test/drivers'

// A codec: a media type, bytes in, a body out (text or bytes, at once or later).
const lines: Codec<string[]> = {
  type: 'text/x-lines',
  decode: (body) => new TextDecoder().decode(body).split('\n'),
  encode: (data) => data.join('\n'),
}
expectTypeOf(lines.decode).returns.toEqualTypeOf<string[] | Promise<string[]>>()
expectTypeOf<Codec['encode']>().returns.toEqualTypeOf<
  string | Uint8Array | Promise<string | Uint8Array>
>()
// @ts-expect-error a codec writes text or bytes
const _bad: Codec = { type: 'a/b', decode: () => 1, encode: () => 1 }
// `codecs` in src/hooks.ts takes codecs of any data.
export const codecs: readonly Codec[] = [lines]

// A route() handler may return data (written by Accept); the typed client reads its type.
const data = route({}, async () => ({ id: 'u1' }))
expectTypeOf<NonNullable<(typeof data)['~types']>['response']>().toEqualTypeOf<{ id: string }>()
const answered = route({}, async () => json({ id: 1 }))
expectTypeOf<NonNullable<(typeof answered)['~types']>['response']>().toEqualTypeOf<{ id: number }>()
// A sync handler returns a Response, as before; data comes from an async one.
const sync = route({}, () => json({ n: 1 }))
expectTypeOf<NonNullable<(typeof sync)['~types']>['response']>().toEqualTypeOf<{ n: number }>()
// @ts-expect-error a handler returns a Response or data, never nothing
route({}, async () => {})
// @ts-expect-error nor nothing at once
route({}, () => {})

// The conformance checks.
expectTypeOf(codecConformance(() => lines, { samples: [['a']], invalid: 'x' })).toEqualTypeOf<
  ConformanceCheck[]
>()
expectTypeOf<CodecConformanceOptions>().toEqualTypeOf<{
  samples: readonly unknown[]
  invalid: Uint8Array | string
}>()
