// Type tests of `fyrqo/fmt` (RFC 0020). Type-checked by `bun run typecheck`, never run.
import { expectTypeOf } from 'bun:test'
import { bytes, date, type NumberOptions, number, plural, toTime } from 'fyrqo/fmt'

// Numbers to text, the same on both runtimes.
expectTypeOf(number).toEqualTypeOf<(n: number, options?: NumberOptions) => string>()
expectTypeOf<NumberOptions>().toExtend<{ decimals?: number; separator?: string }>()
// @ts-expect-error a number, not its text
number('1')
expectTypeOf(plural).toEqualTypeOf<(n: number, one: string, other?: string) => string>()
expectTypeOf(bytes).toEqualTypeOf<(n: number) => string>()

// Dates: a time in ms or an ISO string; a pattern.
expectTypeOf(toTime).toEqualTypeOf<(value: number | string) => number>()
expectTypeOf(date).toEqualTypeOf<(value: number | string, pattern?: string) => string>()
// @ts-expect-error a Date object is not taken: pass its time
date(new Date())
