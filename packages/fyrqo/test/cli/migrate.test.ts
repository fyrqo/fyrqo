import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { migrateRouteFile, migrateTypedRoutes } from '../../src/cli/migrate.ts'

const root = mkdtempSync(join(tmpdir(), 'fyrqo-migrate-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

test('rewrites ReturnType<typeof loader> props to the route id', () => {
  expect(
    migrateRouteFile(
      'export default (p: PageProps<Awaited<ReturnType<typeof loader>>>) => null',
      '/blog/[slug]',
      'page',
    ),
  ).toBe("export default (p: PageProps<'/blog/[slug]'>) => null")
  expect(
    migrateRouteFile('type P = LayoutProps<ReturnType<typeof loader>>', '/(app)', 'layout'),
  ).toBe("type P = LayoutProps<'/(app)'>")
  // Other generics, and the other kind of props, are left alone.
  expect(migrateRouteFile('PageProps<{ a: 1 }>', '/', 'page')).toBeUndefined()
  expect(migrateRouteFile('LayoutProps<ReturnType<typeof loader>>', '/', 'page')).toBeUndefined()
})

test('migrates the route files of an app', async () => {
  const write = (f: string, text: string) => {
    const file = join(root, 'src', 'routes', f)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
  }
  write('(m)/about/+page.tsx', 'export default (p: PageProps<ReturnType<typeof loader>>) => null\n')
  write('+layout.tsx', 'export default (p: LayoutProps<ReturnType<typeof loader>>) => null\n')
  write('lib/+page.ts.bak', 'PageProps<ReturnType<typeof loader>>')
  write('api/+server.ts', 'export const GET = () => new Response()\n')
  expect(await migrateTypedRoutes(root, join(root, 'src', 'routes'))).toEqual([
    'src/routes/(m)/about/+page.tsx',
    'src/routes/+layout.tsx',
  ])
  expect(readFileSync(join(root, 'src', 'routes', '(m)', 'about', '+page.tsx'), 'utf8')).toBe(
    "export default (p: PageProps<'/about'>) => null\n",
  )
  expect(await migrateTypedRoutes(root, join(root, 'src', 'routes'))).toEqual([])
})
