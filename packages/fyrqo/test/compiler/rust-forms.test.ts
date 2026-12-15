/** A page action that implements a contract, compiled to Rust (RFC 0019): its handler reads the validated input. */
import { expect, test } from 'bun:test'
import { emitModule, PortableError, scanModule } from '../../src/compiler/rust/index.ts'

const emit = (source: string): string =>
  emitModule(
    scanModule('/app/src/routes/signup/+page.tsx', 'src/routes/signup/+page.tsx', source),
    {
      resolve: () => undefined,
    },
  )

const PAGE = 'export default function P(props) { return <p>{props.form?.errors?.email}</p> }'

test('implement(contract, handler) as an action: the handler, with its input from ctx.input()', () => {
  const code = emit(
    `import { contract, implement, s } from 'fyrqo/openapi'
const signup = contract({ method: 'POST', path: '/signup', body: s.object({ email: s.string() }) })
export const action = implement(signup, async (ctx, { body }) => ({ welcome: body.email }))
${PAGE}`,
  )
  expect(code).toContain('pub async fn f_action(ctx: std::sync::Arc<fyrqo::Ctx>)')
  expect(code).toContain('ctx.input()')
  // The contract only describes the action: nothing of it runs.
  expect(code).not.toContain('contract')
})

test('route(spec, handler) as an action too; its own hooks are not portable', () => {
  const code = emit(
    `import { route, s } from 'fyrqo/openapi'
import { redirect } from 'fyrqo/server'
export const action = route({ body: s.object({ q: s.string() }) }, async (ctx, { body }) => {
  throw redirect('/x')
})
${PAGE}`,
  )
  expect(code).toContain('pub async fn f_action(')
  expect(() =>
    emit(
      `import { route, s } from 'fyrqo/openapi'
function audit(ctx) { return undefined }
export const action = route({ body: s.object({}), before: [audit] }, async () => null)
${PAGE}`,
    ),
  ).toThrow(PortableError)
})
