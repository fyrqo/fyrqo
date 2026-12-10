import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fyrqoPlugin } from '../../src/compiler/index.ts'

const dir = join(import.meta.dir, '.plugin')
afterAll(() => rmSync(dir, { recursive: true, force: true }))

test('bun plugin compiles tsx, reports islands and collects css', async () => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'style.css'), 'b{color:red}')
  writeFileSync(
    join(dir, 'entry.tsx'),
    `import './style.css'
     export const Btn = () => <button onClick={() => {}}>x</button>`,
  )
  const islands: string[] = []
  const css: string[] = []
  const result = await Bun.build({
    entrypoints: [join(dir, 'entry.tsx')],
    external: ['@fyrqo/server/runtime'],
    plugins: [
      fyrqoPlugin({
        mode: 'ssr',
        root: dir,
        onIslands: (_file, id, names) => islands.push(`${id}#${names.join(',')}`),
        onCss: (file) => css.push(file),
      }),
    ],
  })
  expect(result.success).toBe(true)
  const code = (await result.outputs[0]?.text()) ?? ''
  expect(code).toContain('@fyrqo/server/runtime')
  expect(islands).toEqual(['entry.tsx#Btn'])
  expect(css).toEqual([join(dir, 'style.css')])
})
