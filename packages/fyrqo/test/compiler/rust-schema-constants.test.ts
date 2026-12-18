import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compileRustApp } from '../../src/compiler/rust/index.ts'

const helpers = `import { shapes } from 'example-provider'
const field = shapes.text()
export const result = shapes.record({ message: field })`

async function compile(source: string) {
  const root = mkdtempSync(join(tmpdir(), 'schema-'))
  const srcDir = join(root, 'src')
  try {
    mkdirSync(join(srcDir, 'routes'), { recursive: true })
    writeFileSync(join(srcDir, 'models.ts'), helpers)
    writeFileSync(join(srcDir, 'routes/+server.ts'), source)
    return (await compileRustApp({ root, srcDir })).code
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('schema constants shared by contracts and local routes stay in the build', async () => {
  const code = await compile(`import { contract, route, implement } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'
import { result as message } from '../models.ts'
const responses = { 200: message }
const read = contract({ method: 'GET', path: '/', responses })
export const GET = implement(read, async () => json({ message: 'hello' }))
export const POST = route({ body: message, responses }, async (_ctx, { body }) => json(body))`)
  expect(code).toContain('f_GET')
  expect(code).toContain('f_POST')
  expect(code).not.toContain('example-provider')
  expect(code).not.toContain('c_result')
})

test('a schema used at runtime must still be portable, even through an alias', async () => {
  await expect(
    compile(`import { route } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'
import { result } from '../models.ts'
const alias = result
export const POST = route({ body: result }, async (_ctx, { body }) => json({ example: alias, body }))`),
  ).rejects.toThrow('example-provider')
})
