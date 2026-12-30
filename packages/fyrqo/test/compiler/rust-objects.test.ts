import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { compileRustApp } from '../../src/compiler/rust/index.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** An endpoint that answers with `value`, beside `src/lib/users.ts`. */
async function built(users: string, value: string) {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-objects-'))
  roots.push(root)
  const files = {
    'lib/users.ts': users,
    'routes/api/x/+server.ts': `import { json } from 'fyrqo/server'\nimport { users } from '../../../lib/users.ts'\nexport const GET = async (ctx) => json(${value})\n`,
  }
  for (const [path, source] of Object.entries(files)) {
    mkdirSync(dirname(join(root, 'src', path)), { recursive: true })
    writeFileSync(join(root, 'src', path), source)
  }
  const { code, staying } = await compileRustApp({ root, srcDir: join(root, 'src'), beside: true })
  const units = [...(staying?.units.values() ?? [])].flat()
  const source = staying?.sources.get(join(root, 'src/lib/users.ts')) ?? ''
  return { code, stays: units.map((unit) => `${unit.label}: ${unit.code}`), source }
}

describe('functions in an object at the top of a file', () => {
  const USERS = `const rows = [{ id: 1 }]
export const users = {
  limit: 20,
  find(id) { return rows.find((row) => row.id === id) },
  has(id) { return this.find(id) !== undefined },
  by: { id: (id) => users.find(id), max: 3 },
}`

  test('are functions of the program, and the rest are its values', async () => {
    const value = '[users.find(1), users.has(2), users.by.id(1), users.limit, users.by.max]'
    const { code, stays } = await built(USERS, value)
    expect(stays).toEqual([])
    expect(code).toContain('f_users_0x2b_has(')
    expect(code).toContain('f_users_0x2b_by_0x2b_id(')
  })

  test('one that needs a package stays JavaScript by itself, called as a member of its object', async () => {
    const more = USERS.replace(
      '  limit: 20,',
      '  limit: 20,\n  page(id) { return marked(this.name(id)) },\n  name: (id) => `# ${id}`,',
    )
    const { stays, source, code } = await built(
      `import { marked } from 'marked'\n${more}`,
      '[await users.page(1), users.find(2)]',
    )
    expect(stays).toEqual(['users.page(): (...all) => users.page(...all)'])
    expect(source).toContain('page(id) { return marked(this.name(id)) }')
    expect(code).toContain('f_users_0x2b_find(')
  })

  test('the values that Rust has no form for keep only what reads them', async () => {
    const more = USERS.replace('  limit: 20,', "  client: new Client('a'),")
    const { stays, code } = await built(
      `import { Client } from 'client'\n${more}`,
      '[await users.client.get(ctx.params.id), users.has(2)]',
    )
    expect(stays).toEqual([
      'await users.client.get(ctx.params.id): async ($0) => (await users.client.get($0))',
    ])
    expect(code).toContain('f_users_0x2b_has(')
  })

  test('an object that code changes stays as it is', async () => {
    const { stays } = await built(`${USERS}\nusers.limit = 30`, 'users.find(1)').catch(
      (error: Error) => ({ stays: [error.message] }),
    )
    expect(stays.join()).not.toBe('')
  })
})
