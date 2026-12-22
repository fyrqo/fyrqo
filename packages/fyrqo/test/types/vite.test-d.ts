import { expectTypeOf } from 'bun:test'
import { type FyrqoViteOptions, fyrqo } from 'fyrqo/vite'
import { hydrate, render } from 'fyrqo/vite/client'
import { renderToString } from 'fyrqo/vite/server'

expectTypeOf<Parameters<typeof fyrqo>[0]>().toEqualTypeOf<FyrqoViteOptions | undefined>()
expectTypeOf<FyrqoViteOptions['include']>().toEqualTypeOf<((id: string) => boolean) | undefined>()
expectTypeOf(fyrqo().enforce).toEqualTypeOf<'pre'>()
expectTypeOf(render).toEqualTypeOf<(fn: () => unknown, container: Element) => () => void>()
expectTypeOf(hydrate).toEqualTypeOf<typeof render>()
expectTypeOf(renderToString).returns.toEqualTypeOf<Promise<string>>()
