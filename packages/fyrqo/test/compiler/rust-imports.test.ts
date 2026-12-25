/** An import that the Rust build can't follow: the error names what is in the way. */
import { afterAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { compileRustApp } from '../../src/compiler/rust/index.ts'
import { projects } from '../cli/fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const PAGE = 'export default () => <p>x</p>\n'

/** What the build says of an endpoint that calls the `f` it imports from `source`. */
function says(source: string, files: Record<string, string> = {}): Promise<string> {
  const root = create({
    'src/routes/+page.tsx': PAGE,
    'src/routes/api/+server.ts': `import { f } from '${source}'\nexport const GET = () => new Response(f())\n`,
    ...files,
  })
  return compileRustApp({ root, srcDir: join(root, 'src') }).then(
    () => 'compiled',
    (e: unknown) => String(e),
  )
}
const F = "export const f = () => 'f'\n"

describe('an import of the app that the Rust build can not follow', () => {
  test('a JavaScript file', async () => {
    const why =
      'src/routes/api/+server.ts:1:10: "./f.js" is JavaScript, and the Rust build compiles TypeScript only: rename the file to `.ts`.'
    expect(await says('./f.js', { 'src/routes/api/f.js': F })).toContain(why)
    const without = why.replace('"./f.js"', '"./f"')
    expect(await says('./f', { 'src/routes/api/f.js': F })).toContain(without)
    const jsx = why.replace('f.js', 'f.jsx').replace('`.ts`', '`.tsx`')
    expect(await says('./f.jsx', { 'src/routes/api/f.jsx': F })).toContain(jsx)
  })

  test('a JavaScript file that is there for what it does', async () => {
    const files = {
      'src/routes/api/set.js': 'globalThis.a = 1\n',
      'src/routes/api/+server.ts':
        "import './set.js'\nexport const GET = () => new Response('x')\n",
    }
    expect(await says('', files)).toContain('"./set.js" is JavaScript, and the Rust build')
  })

  test('the name of a TypeScript file as JavaScript would load it', async () => {
    expect(await says('./f.js', { 'src/routes/api/f.ts': F })).toContain(
      'There is no "./f.js", only `f.ts`: write that name in the import.',
    )
    expect(await says('./f.mts', { 'src/routes/api/f.mts': F })).toContain(
      '"./f.mts": the Rust build compiles `.ts` and `.tsx` files. Give the file one of these endings.',
    )
  })

  test('no file at all', async () => {
    expect(await says('./f.ts')).toContain('Cannot resolve "./f.ts".')
  })

  for (const alias of ['#lib/f', '@/lib/f', '~/lib/f', '$lib/f'])
    test(`the alias ${alias}`, async () => {
      expect(await says(alias, { 'src/lib/f.ts': F })).toContain(
        `\`f\` comes from "${alias}", which is a path alias. The Rust build does not read these: import the file by its relative path, such as \`'../lib/f'\`.`,
      )
    })

  test('a package keeps its own text', async () => {
    expect(await says('@app/f')).toContain('`f` comes from "@app/f". Server code that runs in Rust')
  })

  test('a page in JavaScript', async () => {
    const root = create({ 'src/routes/+page.jsx': PAGE })
    const compiled = compileRustApp({ root, srcDir: join(root, 'src') })
    await expect(compiled).rejects.toThrow(
      '"+page.jsx" is JavaScript, and the Rust build compiles TypeScript only: rename the file to `.tsx`.',
    )
  })
})
