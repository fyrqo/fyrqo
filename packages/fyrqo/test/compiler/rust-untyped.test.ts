/** A written `any` in code that is compiled to Rust: a warning with its place, and the app builds as before. */
import { afterAll, expect, test } from 'bun:test'
import { join } from 'node:path'
import { compileRustApp } from '../../src/compiler/rust/index.ts'
import { projects } from '../cli/fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const compile = (files: Record<string, string>) => {
  const root = create({ 'src/routes/+page.tsx': 'export default () => <p>x</p>\n', ...files })
  const transform = (_file: string, source: string) => `// a line more\n${source}`
  return compileRustApp({ root, srcDir: join(root, 'src'), transform }).then((app) =>
    app.untyped.map((line) => line.replace(`${root}/`, '')),
  )
}
const SAYS =
  '`any` turns the type check off. Write the real type, or `unknown` and a check of the value'

test('each written `any` is named with its place in the file as it was written', async () => {
  const lines = await compile({
    'src/lib/label.ts': `// any text, and 'any' as a value
export interface Row { name: string; more: any }
export function label(row: Row, all: any[]): string {
  const any = 'any'
  return \`\${row.name}\${(all as any).length}\${any}\`
}
`,
    'src/routes/api/+server.ts': `import { label } from '../../lib/label.ts'
export const GET = () => new Response(label({ name: 'a', more: 1 }, []))
`,
  })
  expect(lines).toEqual([
    `src/lib/label.ts:2:44: ${SAYS}`,
    `src/lib/label.ts:3:38: ${SAYS}`,
    `src/lib/label.ts:5:32: ${SAYS}`,
  ])
})

test('not of the app, or not compiled: only the loader of the page is named', async () => {
  const f = 'export const f = (x: any): string => `${x}`\n'
  const lines = await compile({
    'node_modules/pkg/index.ts': f,
    '.fyrqo/made.ts': f,
    'src/lib/unused.ts': f,
    'src/lib/types.ts': 'export type Any = any\n',
    'src/routes/api/+server.ts': `import type { Any } from '../../lib/types.ts'
import { f } from '../../../.fyrqo/made.ts'
import { f as g } from '../../../node_modules/pkg/index.ts'
const one: Any = 1
export const GET = () => new Response(f(one) + g(1))
`,
    // Its component runs in the browser only.
    'src/routes/map/+page.tsx': `export const ssr = false
export const loader = () => ({ at: 1 as any })
export default function Map() { return <p>{(1 as any) + 1}</p> }
`,
  })
  expect(lines).toEqual([`src/routes/map/+page.tsx:2:41: ${SAYS}`])
})
