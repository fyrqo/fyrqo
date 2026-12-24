import { afterAll, expect, test } from 'bun:test'
import { buildErrors } from '../../src/cli/build-errors.ts'
import { buildError, PAGE, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

test('a build that fails says where the source has the problem, once for each', async () => {
  const root = create({
    'src/routes/+page.tsx': PAGE,
    // The compiler writes lines of its own above this one.
    'src/components/Cart.tsx': `import { total } from './total.ts'
import { icon } from 'no-such-icons'
export function Cart() {
  return <button onClick={() => {}}>{icon} {total}</button>
}
`,
    'src/components/total.ts': `export const total = 1\nexport { icon } from 'no-such-icons'\n`,
  })
  const message = await buildError(root)
  expect(message).toStartWith('Server build failed:\n')
  expect(message).toMatch(
    /\n {2}src\/components\/(?:Cart\.tsx:2|total\.ts:2): Could not resolve: "no-such-icons"/,
  )
  expect(message.split('Could not resolve')).toHaveLength(2)
})

test('an error in compiled code names the file alone, and one of a check stays as it is', () => {
  const root = create({ 'src/a.tsx': 'export const A = () => <p />\n' })
  const at = (line: number, lineText: string) => ({ file: `${root}/src/a.tsx`, line, lineText })
  expect(
    buildErrors(
      [
        { message: 'Unexpected ;', position: at(4, 'const _tmpl$0 = ;') },
        { message: 'src/a.tsx:1: a check says no', position: at(0, '') },
        { message: 'no place' },
      ],
      root,
    ),
  ).toBe('  src/a.tsx: Unexpected ;\n  src/a.tsx:1: a check says no\n  no place')
})
