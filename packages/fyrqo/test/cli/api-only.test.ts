import { afterAll, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { scanRoutes } from '#router/scan'
import { loadConfig } from '../../src/cli/config.ts'
import { writeRustCrate } from '../../src/cli/rust.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const files = {
  'src/routes/api/+server.ts':
    "import { json } from 'fyrqo/server'; export function GET() { return json({ ok:true }) }",
  'src/routes/+page.tsx': 'export default function Home(){return <p>public page</p>}',
  'src/routes/+loading.tsx': 'export default function Loading(){return <p>loading</p>}',
  'src/routes/+error.tsx': 'export default function ErrorPage(){return <p>page failed</p>}',
  'src/routes/+404.tsx': 'export default function Missing(){return <p>missing page</p>}',
}

test('an endpoint-only deployment strips page boundaries and loading modules even from shared layouts', async () => {
  const root = create({
    ...files,
    'fyrqo.config.ts': "export default {backend:{routes:{include:['/api']}}}",
    'src/routes/+layout.tsx':
      "import { Panel } from '../Panel.tsx'; export const rules = { bodyLimit: 321 }; export default function Layout(){return <Panel/>}",
    'src/Panel.tsx':
      "export function Panel(){return <button onClick={()=>alert('mustNotShipPanel')}>panel</button>}",
  })
  const config = await loadConfig(root)
  const scan = await scanRoutes(config.routesDir, { routes: config.backend.routes })
  expect(scan.fallbacks).toEqual([])
  expect(scan.loading).toEqual([])
  expect(scan.notFound).toBeUndefined()
  expect(scan.routes[0]?.error).toBeUndefined()
  expect(scan.routes[0]?.notFound).toBeUndefined()
  expect(scan.routes[0]?.ruleLayouts?.length).toBe(1)
  const dir = await writeRustCrate(config, () => {})
  const code = readFileSync(join(dir, 'src', 'app.rs'), 'utf8')
  expect(code).toContain('321')
  expect(code).toContain('fyrqo::EndpointModule')
  expect(code).not.toMatch(
    /fyrqo::(?:PageModule|Render)|mustNotShipPanel|app::render_fn|page failed/,
  )
  const manifest = readFileSync(join(dir, 'Cargo.toml'), 'utf8')
  expect(manifest).not.toContain('"renderer"')
  expect(manifest).toMatch(/^fyrqo-server = .*default-features = false/m)
})

test('a mixed build retains the Rust renderer and page boundaries', async () => {
  const config = await loadConfig(create(files))
  const dir = await writeRustCrate(config, () => {})
  const code = readFileSync(join(dir, 'src', 'app.rs'), 'utf8')
  expect(code).toContain('fyrqo::PageModule')
  expect(code).toContain('fyrqo::EndpointModule')
  expect(code).toContain('page failed')
  expect(readFileSync(join(dir, 'Cargo.toml'), 'utf8')).toContain('"renderer"')
})
