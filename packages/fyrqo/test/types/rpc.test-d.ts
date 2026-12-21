import { expectTypeOf } from 'bun:test'
import { contract, s, unaryRpc } from 'fyrqo/openapi'

const rpc = unaryRpc(
  contract({
    method: 'POST',
    path: '/catalog.Items/Find',
    body: s.object({ id: s.string() }),
    responses: { 200: s.object({ found: s.boolean() }) },
  }),
)
expectTypeOf(unaryRpc).toBeFunction()
expectTypeOf(rpc.call).returns.toEqualTypeOf<Promise<{ found: boolean }>>()
expectTypeOf(rpc.call).parameter(1).toEqualTypeOf<{ id: string }>()
rpc.implement((_ctx, input) => ({ found: input.id.length > 0 }))
// @ts-expect-error output is checked against the response schema
rpc.implement(() => ({ found: 1 }))
