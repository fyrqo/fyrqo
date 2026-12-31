// What the guide says of a production build: the check of its answers can be turned on for a test, and the
// description of the API stays in development.
import { afterAll, expect, test } from 'bun:test'
import { apiDocs, openapi } from '../../src/cli/builtin-plugins.ts'
import { loadApp } from '../../src/cli/testing/app.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const app = (checked: boolean): string =>
  create({
    'fyrqo.config.ts': `export default ${JSON.stringify({
      api: { validateResponses: checked ? true : { dev: true } },
      plugins: [openapi({ enabled: { dev: true } }), apiDocs({ enabled: { dev: true } })],
    })}`,
    'src/routes/orders/+server.ts': `import { route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'
const row: { total: number } = JSON.parse('{ "totl": 3 }')
export const GET = route({ responses: { 200: s.object({ total: s.number() }) } }, () => json(row))
`,
  })

test('a production build checks its answers when the config says so, and never serves what is for development', async () => {
  for (const [checked, dev, status, document] of [
    [false, false, 200, 404],
    [true, false, 500, 404],
    [false, true, 500, 200],
  ] as const) {
    await using built = await loadApp(app(checked), { dev })
    const get = (path: string) => built(new Request(`http://localhost${path}`))
    const answer = await get('/orders')
    expect(answer.status).toBe(status)
    if (status === 500) expect(await answer.json()).toMatchObject({ errors: [{ path: '/total' }] })
    expect([(await get('/openapi.json')).status, (await get('/docs/api')).status]).toEqual([
      document,
      document,
    ])
  }
}, 60_000)
