import { afterAll, expect, test } from 'bun:test'
import { join } from 'node:path'
import { build } from '../../src/cli/build.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const CONTRACT = `import { contract, s } from 'fyrqo/openapi'
export const getUser = contract({ method: 'GET', path: '/api/users/[id]', params: s.object({ id: s.string() }) })
`
const ENDPOINT = (method: string) => `import { implement } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'
import { getUser } from '../../../../contracts/users.ts'
export const ${method} = implement(getUser, async (_ctx, { params }) => json({ id: params.id }))
`

/** Builds an app with the contract implemented at `route` by `method`. */
async function buildWith(route: string, method: string): Promise<unknown> {
  const root = create({
    'src/contracts/users.ts': CONTRACT,
    [`src/routes/${route}/+server.ts`]: ENDPOINT(method),
  })
  const loaded = await loadConfig(root)
  // No OpenAPI document asked for: the check runs because a route implements a contract.
  return build(
    { ...loaded, api: { ...loaded.api, document: null }, outDir: join(root, 'dist') },
    { env: {} },
  )
}

test('a route implementing its own contract builds', async () => {
  expect(await buildWith('api/users/[id]', 'GET')).toBeDefined()
}, 60_000)

test("a route implementing another path's or method's contract fails the build, naming both", async () => {
  await expect(buildWith('api/people/[id]', 'GET')).rejects.toThrow(
    'GET /api/people/[id]: the contract says GET /api/users/[id]',
  )
  await expect(buildWith('api/users/[id]', 'DELETE')).rejects.toThrow(
    'DELETE /api/users/[id]: the contract says GET /api/users/[id]',
  )
}, 60_000)
