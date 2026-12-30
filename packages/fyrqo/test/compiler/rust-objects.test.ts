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
async function built(users: string, value: string, more: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-objects-'))
  roots.push(root)
  const files = {
    ...more,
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

describe('a class that is an object with functions', () => {
  const REPO = `export interface Row { id: number; name: string }
export class Repo {
  private readonly limit = 2
  constructor(private readonly rows: Row[], readonly label = 'all') {}
  static of(name: string) { return name.length }
  get size() { return this.rows.length }
  find(id: number) { return this.rows.find((row) => row.id === id) }
  has(id: number) { return this.find(id) !== undefined && this.size <= this.limit }
}
export class Users {
  constructor(private readonly repo: Repo) {}
  async name(id: number) { return this.repo.find(id)?.name ?? this.repo.label }
}
const repo = new Repo([{ id: 1, name: 'a' }])
export const users = new Users(repo)
export const about = (from: Repo) => [from.size, from.has(1), Repo.of('abc')]
export const all = () => about(repo)`

  test('is made of functions of the program', async () => {
    const value = '[await users.name(1), await users.name(ctx.params.id)]'
    const { code, stays } = await built(REPO, value)
    expect(stays).toEqual([])
    for (const name of ['Repo_0x2b_new(', 'Repo_0x2b_size(', 'Users_0x2b_name('])
      expect(code).toContain(name)
  })

  test('one with a method that Rust has no form for stays JavaScript as a whole', async () => {
    const more = REPO.replace('static of(', 'page() { return marked(this.label) }\n  static of(')
    const { stays, source } = await built(
      `import { marked } from 'marked'\n${more}`,
      'await users.name(1)',
    )
    expect(stays).toEqual([
      'await users.name(1): async () => (await users.name(1))',
      'about(): about',
      'all(): all',
    ])
    expect(source).toContain('page() { return marked(this.label) }')
  })

  test('one that changes itself, extends another or hides a field too', async () => {
    for (const members of [
      'n = 0; add() { this.n += 1; return this.n }',
      '#n = 1; add() { return this.#n }',
      'static n = 1; add() { return 1 }',
      'n = 1; toJSON() { return 2 } add() { return this.n }',
    ]) {
      const { stays } = await built(
        `class Cart { ${members} }\nexport const users = { add: () => new Cart().add() }`,
        'await users.add()',
      )
      expect([members, stays.length]).toEqual([members, 1])
    }
  })

  test('a class of another file, imported as a type alone', async () => {
    const { code, stays } = await built(
      `import type { Repo } from './repo.ts'
import { Repo as Rows } from './index.ts'
class Service { constructor(private readonly repo: Repo) {} first() { return this.repo.find(1) } }
export const users = { first: () => new Service(new Rows([1])).first() }`,
      'users.first()',
      {
        'lib/index.ts': "export { Repo } from './repo.ts'",
        'lib/repo.ts':
          'export class Repo { constructor(private rows: number[]) {} find(at: number) { return this.rows[at] } }',
      },
    )
    expect(stays).toEqual([])
    expect(code).toContain('f_Repo_0x2b_find(')
  })

  test('an instance goes only to those who know its class', async () => {
    for (const code of [
      'Object.keys(repo)',
      '{ repo }',
      '[repo]',
      'JSON.stringify(repo)',
      'pass(repo)',
    ]) {
      const { stays } = await built(
        `${REPO}\nconst pass = (it) => it.size\nexport const what = () => (${code})`.replace(
          'export const users =',
          'export const users = { what: () => what() }\nexport const others =',
        ),
        'users.what()',
      ).catch((error: Error) => ({ stays: [error.message] }))
      expect([code, stays.length > 0]).toEqual([code, true])
    }
  })
})

describe('a class of errors', () => {
  const ERRORS = `export class AppError extends Error {
  constructor(message: string, readonly code = 'app') { super(message); this.name = 'AppError' }
}
export class Missing extends AppError {
  constructor(readonly id: number) { super('No row ' + id, 'missing') }
}
const find = (id: number) => { if (id > 1) throw new Missing(id); return id }
const code = (id: number) => {
  try { return String(find(id)) } catch (e) {
    return e instanceof Missing ? e.code + e.id : e instanceof Error ? e.message : ''
  }
}
export const users = { code, by: { id: find, max: 3 } }`

  test('is thrown, caught and asked for in the program', async () => {
    const { code, stays } = await built(
      ERRORS,
      '[users.code(3), users.by.id(1), users.by.max, ctx.search.ids.map(users.code)]',
    )
    expect(stays).toEqual([])
    expect(code).toContain('fyrqo::answers::own("AppError", &["src/lib/users.ts#Missing", ')
    expect(code).toContain('fyrqo::answers::is_own(')
  })

  test('one that the JavaScript throws is there only, with all that asks for it', async () => {
    const { stays, code } = await built(
      `import { marked } from 'marked'\n${ERRORS.replace('return id }', 'return marked(String(id)) }')}`,
      'users.code(3)',
    )
    expect(stays).toEqual(['find(): find', 'code(): code'])
    expect(code).not.toContain('fyrqo::answers::is_own(')
  })

  test('one that does more than to set its fields stays, and those that extend it', async () => {
    const { stays, code } = await built(
      ERRORS.replace("this.name = 'AppError' }", "this.name = 'AppError' } text() { return 1 }"),
      'users.code(3)',
    )
    expect(stays).toEqual(['find(): find', 'code(): code'])
    expect(code).not.toContain('Missing_0x2b_made')
  })
})
