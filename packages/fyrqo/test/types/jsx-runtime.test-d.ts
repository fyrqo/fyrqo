// Type tests of `fyrqo/jsx-runtime` and `fyrqo/jsx-dev-runtime` (RFC 0020). Type-checked by `bun run typecheck`,
// never run. JSX is compiled away, so the runtime functions exist only to fail loudly when something calls them.
import { expectTypeOf } from 'bun:test'
import type * as main from 'fyrqo'
import {
  Fragment as DevFragment,
  type JSX as DevJSX,
  jsx as devJsx,
  jsxDEV as devJsxDEV,
  jsxs as devJsxs,
} from 'fyrqo/jsx-dev-runtime'
import { Fragment, type JSX, jsx, jsxDEV, jsxs } from 'fyrqo/jsx-runtime'

// Never called by compiled code: each one throws, so its result is `never`.
expectTypeOf(jsx).toEqualTypeOf<(...args: unknown[]) => never>()
expectTypeOf(jsxs).toEqualTypeOf<(...args: unknown[]) => never>()
expectTypeOf(jsxDEV).toEqualTypeOf<(...args: unknown[]) => never>()
expectTypeOf(Fragment).toEqualTypeOf<(...args: unknown[]) => never>()

// The JSX namespace TypeScript checks elements with is `fyrqo`'s.
expectTypeOf<JSX.Element>().toEqualTypeOf<main.JSX.Element>()
expectTypeOf<JSX.IntrinsicElements['a']>().toHaveProperty('href')
expectTypeOf<JSX.IntrinsicElements['my-element']>().toHaveProperty('class')
// @ts-expect-error a tag that is no HTML or SVG element and has no dash is unknown
expectTypeOf<JSX.IntrinsicElements['notatag']>().toBeObject()

// The dev runtime is the same module.
expectTypeOf(devJsx).toEqualTypeOf(jsx)
expectTypeOf(devJsxs).toEqualTypeOf(jsxs)
expectTypeOf(devJsxDEV).toEqualTypeOf(jsxDEV)
expectTypeOf(DevFragment).toEqualTypeOf(Fragment)
expectTypeOf<DevJSX.Element>().toEqualTypeOf<JSX.Element>()
