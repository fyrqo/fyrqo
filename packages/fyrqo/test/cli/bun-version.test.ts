import { afterAll, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const PACKAGES = join(import.meta.dir, '..', '..', '..')

/** Needs Bun 99, and cannot read the code of the command line: this Bun is as one that is too old. */
const OLD = `import { readFileSync } from 'node:fs'
Bun.plugin({
  name: 'old',
  setup(build) {
    build.onLoad({ filter: /(?:bun-version|versions)\\.ts$/ }, ({ path }) => ({
      contents: readFileSync(path, 'utf8').replace('[1, 4, 5]', '[99, 0, 0]').replace('>=1.4.5', '>=99.0.0'),
      loader: 'ts',
    }))
    build.onLoad({ filter: /cli[/\\\\]cli\\.ts$/ }, () => ({ contents: 'const = 1', loader: 'ts' }))
  },
})`

function withOldBun(...command: string[]) {
  const root = create({ 'old.ts': OLD })
  const { exitCode, stderr } = Bun.spawnSync(
    [process.execPath, '--preload', join(root, 'old.ts'), ...command],
    { cwd: root, env: { ...process.env, NO_COLOR: '1' } },
  )
  return { exitCode, said: stderr.toString().trim(), app: existsSync(join(root, 'app')) }
}

const needed = `Fyrqo needs Bun 99.0.0 or newer, this is ${Bun.version}: run \`bun upgrade\``

test('a Bun that is too old says so in one line, whatever the command', () => {
  for (const command of ['dev', 'build', 'doctor'])
    expect(withOldBun(join(PACKAGES, 'fyrqo/bin/fyrqo.ts'), command)).toEqual({
      exitCode: 1,
      said: `error ${needed}`,
      app: false,
    })
})

test('it creates no app that cannot run', () => {
  const starter = join(PACKAGES, 'create-fyrqo/src/index.ts')
  expect(withOldBun(starter, 'app', '--yes', '--no-install', '--no-git')).toEqual({
    exitCode: 1,
    said: needed,
    app: false,
  })
})
