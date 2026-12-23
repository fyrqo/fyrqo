import { afterAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { appEnv, dotenvFiles, envNote, startEnv } from '../../src/cli/env.ts'
import { withoutComments } from '../core/markup.ts'
import { projects, TSCONFIG } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const cli = join(import.meta.dir, '..', '..', 'bin', 'fyrqo.ts')
/** The usual files. Each names itself in the variables it sets. */
const FILES = {
  '.env': 'FYRQO_PUBLIC_API=env\nSHARED=env\n',
  '.env.development': 'FYRQO_PUBLIC_API=development\nDATABASE_URL=development\n',
  '.env.production': 'FYRQO_PUBLIC_API=production\nDATABASE_URL=production\n',
  '.env.local': 'FROM_LOCAL=local\n',
}
/** An app that says which environment its config sees, and shows what its build and its server read. */
const APP = {
  'tsconfig.json': TSCONFIG,
  'fyrqo.config.ts': `const { NODE_ENV, DATABASE_URL, SHARED, FROM_LOCAL } = process.env
console.log(['config sees', NODE_ENV, DATABASE_URL, SHARED, FROM_LOCAL].join(' '))
export default {}
`,
  'src/routes/+page.tsx': `export const loader = () => process.env.DATABASE_URL
export default ({ data }) => <p>{import.meta.env.FYRQO_PUBLIC_API}/{data}</p>
`,
}
/** This run's variables, without those of the fixture and without the test runner's `NODE_ENV=test`. */
const clean = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) => !/^(FYRQO_PUBLIC_API|DATABASE_URL|SHARED|FROM_LOCAL|NODE_ENV|BUN_ENV)$/.test(name),
  ),
)
const fyrqo = (cwd: string, args: string[], env: Record<string, string> = {}): string => {
  const run = Bun.spawnSync([process.execPath, cli, ...args], {
    cwd,
    env: { ...clean, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  return run.stdout.toString() + run.stderr.toString()
}
/** Starts `command` in `cwd` and returns the page it serves, with everything it printed until then. */
async function served(
  cwd: string,
  command: string[],
  env: Record<string, string> = {},
): Promise<{ page: string; said: string }> {
  const child = Bun.spawn([process.execPath, ...command], {
    cwd,
    env: { ...clean, FYRQO_WORKERS: '1', ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const errors = new Response(child.stderr).text()
  let said = ''
  let page = ''
  const reader = child.stdout.pipeThrough(new TextDecoderStream()).getReader()
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    said += part.value
    const url = /http:\/\/\S+/.exec(Bun.stripANSI(said))?.[0].replace('0.0.0.0', '127.0.0.1')
    if (!url) continue
    const html = await (await fetch(url, { headers: { accept: 'text/html' } })).text()
    page = withoutComments(/<body[\s\S]*?<p>(.*?)<\/p>/.exec(html)?.[1] ?? html)
    break
  }
  child.kill()
  await child.exited
  return { page, said: said + (await errors) }
}

describe('a command works as production or as development, and reads the `.env` files of that mode', () => {
  test('build, start, preview and the built server', async () => {
    const root = create({ ...APP, ...FILES })
    const built = fyrqo(root, ['build'])
    expect(built).toContain('environment: production (.env, .env.production, .env.local)')
    expect(built).toContain('config sees production production env local')
    const page = 'production/production'
    const start = await served(root, [cli, 'start', '--port', '0'])
    expect(start.page).toBe(page)
    expect(start.said).toContain('config sees production production env local')
    expect((await served(root, [cli, 'preview', '--port', '0'])).page).toBe(page)
    // Bun alone picks the file by `NODE_ENV`: the server says when it took development's.
    const bare = await served(root, ['dist/index.js', '--port', '0'])
    expect(bare.page).toBe('production/development')
    expect(bare.said).toContain('NODE_ENV is not set, so Bun read .env.development.')
    const set = await served(root, ['dist/index.js', '--port', '0'], { NODE_ENV: 'production' })
    expect(set.page).toBe(page)
    expect(set.said).not.toContain('NODE_ENV')
  }, 120_000)

  test('every other command, by the mode it loads the config in', async () => {
    const root = create({ ...APP, ...FILES })
    for (const [mode, commands] of Object.entries({
      production: [['config', 'show'], ['resources'], ['routes'], ['deploy', 'plan'], ['jobs']],
      development: [['sync'], ['check'], ['doctor'], ['info'], ['add', 'left-pad', '--bad']],
    }))
      for (const command of commands) {
        const said = /config sees .*/.exec(fyrqo(root, command))?.[0]
        // `add` stops at the flag before it loads the config or installs anything.
        const expected = command[0] === 'add' ? undefined : `config sees ${mode} ${mode} env local`
        expect([...command, said]).toEqual([...command, expected])
      }
    const dev = await served(root, [cli, 'dev', '--port', '0'])
    expect(dev.said).toContain('config sees development development env local')
    expect(dev.page).toBe('development/development')
  }, 120_000)

  test('NODE_ENV decides when the environment sets it, and not when a file does', () => {
    const root = create({ ...APP, ...FILES })
    expect(fyrqo(root, ['build'], { NODE_ENV: 'development' })).toContain(
      'environment: development (.env, .env.development, .env.local)',
    )
    expect(fyrqo(root, ['build'], { NODE_ENV: 'test' })).toContain('environment: test (.env)')
    expect(fyrqo(root, ['sync'], { NODE_ENV: 'production' })).toContain(
      'config sees production production env local',
    )
    const named = create({ ...APP, ...FILES, '.env': 'NODE_ENV=development\nSHARED=env\n' })
    expect(fyrqo(named, ['build'])).toContain('config sees production production env local')
    const other = create({ ...APP, ...FILES, '.env': 'NODE_ENV=production\nSHARED=env\n' })
    expect(fyrqo(other, ['sync'])).toContain('config sees development development env local')
  }, 120_000)

  test("with --root, the app's files and none of the folder the command is run in", () => {
    const root = create({
      '.env.production': 'DATABASE_URL=workspace\nSHARED=workspace\n',
      '.env.development': 'DATABASE_URL=workspace\nFROM_LOCAL=workspace\n',
      ...Object.fromEntries(
        Object.entries({ ...APP, ...FILES }).map(([file, text]) => [`app/${file}`, text]),
      ),
    })
    expect(fyrqo(root, ['build', '--root', 'app'])).toContain(
      'config sees production production env local',
    )
    expect(fyrqo(root, ['sync', '--root', 'app'])).toContain(
      'config sees development development env local',
    )
  }, 120_000)

  test('the processes a command starts work with the same values', () => {
    const say = "console.log('generator sees ' + process.env.SHARED)"
    const generate = `export default { types: { generate: [[process.execPath, '-e', ${JSON.stringify(say)}]] } }`
    const workspace = create({
      'package.json': '{ "workspaces": ["apps/*"] }',
      '.env': 'SHARED=workspace\nFROM_LOCAL=workspace\n',
      'apps/one/package.json': '{ "name": "one" }',
      'apps/one/.env': 'SHARED=one\n',
      'apps/one/fyrqo.config.ts': APP['fyrqo.config.ts'],
      'apps/one/src/routes/+page.tsx': 'export default () => <p>one</p>',
      'apps/two/.env': 'SHARED=two\n',
      'apps/two/fyrqo.config.ts': generate,
      'apps/two/src/routes/+page.tsx': 'export default () => <p>two</p>',
    })
    expect(fyrqo(workspace, ['sync', '--root', 'apps/two'])).toContain('generator sees two')
    const synced = fyrqo(workspace, ['sync', '--workspace'], { DATABASE_URL: 'shell' })
    expect(synced).toContain('config sees development shell one \n')
  }, 120_000)

  // Elsewhere nothing tells a variable the environment set from one a file gave, when both hold one value.
  test.if(process.platform === 'linux')(
    "a variable of the environment wins over every file, also with the value of development's",
    () => {
      const root = create({ ...APP, ...FILES })
      const said = fyrqo(root, ['build'], { DATABASE_URL: 'development' })
      expect(said).toContain('config sees production development env local')
      expect(said).toContain(
        'environment: production (.env, .env.production, .env.local; set by the environment itself: DATABASE_URL)',
      )
    },
    120_000,
  )

  test('a file given to Bun itself wins over the files of the app', () => {
    const files = { '.env.staging': 'FYRQO_PUBLIC_API=staging\nDATABASE_URL=staging\n' }
    const root = create({ ...APP, ...FILES, ...files })
    const bun = (...flags: string[]): string => {
      const run = Bun.spawnSync([process.execPath, ...flags, cli, 'build'], {
        cwd: root,
        env: clean,
        stdout: 'pipe',
      })
      return run.stdout.toString()
    }
    for (const flags of [['--env-file=.env.staging'], ['--env-file', '.env.staging']]) {
      const said = bun(...flags)
      expect(said).toContain('config sees production staging env local')
      expect(said).toContain(
        'environment: production (.env, .env.production, .env.local; set by the environment itself: FYRQO_PUBLIC_API, DATABASE_URL)',
      )
    }
    const none = bun('--no-env-file')
    expect(none).toContain('environment: production (no .env files)')
    expect(none).toContain('config sees production   ')
  }, 120_000)

  test('jobs says which environment it works on', () => {
    const root = create({
      ...APP,
      ...FILES,
      'src/jobs/tidy.ts': "import { job } from 'fyrqo/jobs'\nexport default job({ run() {} })\n",
    })
    fyrqo(root, ['build'])
    const said = fyrqo(root, ['jobs', 'list'])
    expect(said).toContain('environment: production (.env, .env.production, .env.local)')
    expect(said).toContain('tidy')
  }, 120_000)

  test('a folder without files, and one whose bunfig.toml turns them off', () => {
    const none = create(APP)
    expect(fyrqo(none, ['build'])).toContain('environment: production (no .env files)')
    const off = create({ ...APP, ...FILES, 'bunfig.toml': 'env = false\n' })
    const said = fyrqo(off, ['build'])
    expect(said).toContain('environment: production (no .env files)')
    expect(said).toContain('config sees production   ')
  }, 120_000)
})

describe('appEnv', () => {
  test('starts no process when Bun has read the right files', () => {
    const root = create(FILES)
    const env = { PATH: '/bin', NODE_ENV: 'production', SHARED: 'env' }
    const spawn = Bun.spawnSync
    let started = 0
    Bun.spawnSync = ((...args: Parameters<typeof spawn>) => {
      started++
      return spawn(...args)
    }) as typeof spawn
    try {
      expect(appEnv({ root, cwd: root, env, started: env, mode: 'development' })).toMatchObject({
        remove: [],
        set: {},
        mode: 'production',
      })
      expect(appEnv({ root, cwd: root, env: { SHARED: 'env' }, mode: 'development' })).toEqual({
        remove: [],
        set: { NODE_ENV: 'development' },
        mode: 'development',
        files: ['.env', '.env.development', '.env.local'],
        outside: [],
      })
      expect(started).toBe(0)
    } finally {
      Bun.spawnSync = spawn
    }
  })

  test('the files of each mode, in the order Bun reads them', () => {
    const root = create({
      ...FILES,
      '.env.test': '',
      '.env.staging': '',
      '.env.production.local': '',
      '.env.test.local': '',
    })
    const production = ['.env', '.env.production', '.env.local', '.env.production.local']
    expect(dotenvFiles(root, 'production')).toEqual(production)
    expect(dotenvFiles(root, 'test')).toEqual(['.env', '.env.test', '.env.test.local'])
    for (const mode of [undefined, 'development', 'staging'])
      expect(dotenvFiles(root, mode)).toEqual(['.env', '.env.development', '.env.local'])
  })

  test.if(process.platform === 'linux')('startEnv is the environment the process was given', () => {
    const root = create({ '.env': 'GIVEN=file\nFROM_FILE=1\n' })
    const env = join(import.meta.dir, '..', '..', 'src', 'cli', 'env.ts')
    const run = Bun.spawnSync(
      [
        process.execPath,
        '-e',
        `const { startEnv } = await import(${JSON.stringify(env)}); console.log(JSON.stringify([startEnv(), process.env.FROM_FILE]))`,
      ],
      { cwd: root, env: { PATH: '/bin', GIVEN: 'a=b' }, stdout: 'pipe' },
    )
    expect(JSON.parse(run.stdout.toString())).toEqual([{ PATH: '/bin', GIVEN: 'a=b' }, '1'])
    expect(startEnv()).toMatchObject({ PATH: process.env.PATH })
  })

  test('the note names the mode, the files and what the environment sets itself', () => {
    const env = { remove: [], set: {}, mode: 'production', files: ['.env'], outside: ['A', 'B'] }
    expect(envNote(env)).toBe('environment: production (.env; set by the environment itself: A, B)')
    expect(envNote({ ...env, files: [], outside: [] })).toBe(
      'environment: production (no .env files)',
    )
  })
})
