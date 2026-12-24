import { afterAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { checkOptions, pathsOption, withBuildLists } from '../../src/cli/options.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const check = (line: string) => () => checkOptions(line.split(' '))

describe('the options of a command', () => {
  test('one that it does not read stops every command', () => {
    const commands =
      'dev build preview start config resources routes jobs check doctor info sync migrate mcp tauri'
    const i18n = 'extract inspect status check diff add prune export'
    for (const command of [
      ...commands.split(' '),
      ...i18n.split(' ').map((sub) => `i18n ${sub}`),
    ]) {
      expect(check(`${command} --no-such-option`), command).toThrow(
        `\`fyrqo ${command}\` does not read --no-such-option`,
      )
      expect(check(`${command} --root ..`), command).not.toThrow()
    }
  })

  test('a letter off is told with the right name; an option of another command is not', () => {
    expect(check('build --exlude=/admin')).toThrow(
      'does not read --exlude: did you mean --exclude?',
    )
    expect(check('preview --includes /api')).toThrow('did you mean --include?')
    expect(check('build --port 3000')).toThrow('does not read --port. `fyrqo --help` lists')
    expect(check('i18n extract --dry-run')).toThrow('`fyrqo i18n extract` does not read --dry-run')
  })

  test('an empty value, a missing one and one that is another option', () => {
    for (const args of [
      ['--exclude', ''],
      ['--exclude='],
      ['--exclude', ' , '],
      ['--include'],
      ['--include', '--parallel'],
      ['--port='],
    ])
      expect(() => checkOptions(['preview', ...args]), args.join(' ')).toThrow('needs a value')
    expect(check('build --sbom=no')).toThrow('--sbom takes no value')
  })

  test('words, numbers, texts and what follows `--` are no options', () => {
    expect(check('build web api --parallel 2 --report files --exclude /a')).not.toThrow()
    expect(check('dev --parallel=3 --port=0 -- --own')).not.toThrow()
    expect(check('jobs send count -5')).not.toThrow()
    expect(() => checkOptions(['i18n', 'inspect', '-x marks the spot'])).not.toThrow()
    // Only an app that runs has options of its own. Some package managers hand on the `--` of `run build -- …`.
    expect(check('build -- --exlude /admin')).toThrow('did you mean --exclude?')
    expect(check('build -- --exclude /admin')).not.toThrow()
  })

  test('an option of `start` after `--` stops it: the server would not get it', () => {
    for (const late of ['--exclude /admin', '--service=web', '--root ..'])
      expect(check(`start -- --own ${late}`), late).toThrow(
        `[fyrqo] ${late.split(/[ =]/)[0]} stands after \`--\`, where only the app's own options go`,
      )
    expect(check('start web --port 80 -- --own')).not.toThrow()
    // The app runs in the process of these two, which read their options wherever they stand.
    expect(check('dev -- --port 4000')).not.toThrow()
    expect(check('preview -- --port 4000')).not.toThrow()
  })
})

test('both lists count when an option with paths is given twice', () => {
  const args = ['--exclude', '/admin', 'web', '--exclude=/internal']
  expect(pathsOption(args, '--exclude')).toBe('/admin,/internal')
  expect(pathsOption(args, '--include')).toBeUndefined()
})

test('a build takes the lists of the config and of the command', () => {
  const include = ['/api']
  expect(withBuildLists(undefined, undefined)).toBeUndefined()
  expect(withBuildLists({ include }, undefined)).toEqual({ include })
  expect(withBuildLists(undefined, { include })).toEqual({ include })
  expect(withBuildLists({ include, exclude: ['/api/a'] }, { exclude: ['/api/b'] })).toEqual({
    include,
    exclude: ['/api/a', '/api/b'],
  })
  expect(() => withBuildLists({ include }, { include: ['/api/v1'] })).toThrow('both set')
})

test('`fyrqo build --exclude` leaves the route out of the build', () => {
  const root = create({
    'package.json': '{"name":"app","type":"module"}',
    'fyrqo.config.ts': 'export default {}',
    'tsconfig.json': JSON.stringify({
      compilerOptions: {
        strict: true,
        noUncheckedIndexedAccess: true,
        exactOptionalPropertyTypes: true,
      },
    }),
    'src/routes/api/+server.ts': 'export const GET = () => new Response("ok")',
    'src/routes/admin/+server.ts': 'export const GET = () => new Response("secret")',
  })
  const fyrqo = (...args: string[]) => {
    const { exitCode, stdout, stderr } = Bun.spawnSync(
      [process.execPath, join(import.meta.dir, '../../bin/fyrqo.ts'), ...args],
      { cwd: root, env: { ...process.env, NO_COLOR: '1' } },
    )
    return { exitCode, out: `${stdout}${stderr}` }
  }
  expect(fyrqo('build', '--exclude', '')).toMatchObject({
    exitCode: 1,
    out: 'error [fyrqo] --exclude needs a value\n',
  })
  const { exitCode, out } = fyrqo('build', '--exclude', '/admin')
  expect({ exitCode, out }).toMatchObject({ exitCode: 0 })
  expect(out).toContain('1 served, 1 left out (exclude /admin)')
  const answers = Bun.spawnSync(
    [
      process.execPath,
      '-e',
      `const { handler } = await import(${JSON.stringify(join(root, 'dist/server/entry.js'))})
for (const path of ['/api', '/admin'])
  console.log(path, (await handler(new Request('http://a.test' + path))).status)
process.exit()`,
    ],
    { cwd: root },
  )
  expect(`${answers.stdout}${answers.stderr}`).toBe('/api 200\n/admin 404\n')
}, 30_000)
