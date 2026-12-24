import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, sep } from 'node:path'
import type { Options } from './options.ts'
import { scaffold } from './scaffold.ts'

/** Plan from the actual starter so the preview and installed files agree. */
export function initialize(
  options: Options,
  target: string,
  version: string,
  dryRun: boolean,
): void {
  if (lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink())
    throw new Error('Refusing symbolic link: ' + target)
  const temp = mkdtempSync(join(tmpdir(), 'fyrqo-init-'))
  const stage = join(temp, basename(target) || 'app')
  try {
    scaffold(options, stage, version)
    const files = Array.from(
      new Bun.Glob('**/*').scanSync({ cwd: stage, dot: true, onlyFiles: true }),
    ).sort()
    const pending: string[] = []
    for (const name of files) {
      let file = target
      for (const part of name.split(sep)) {
        file = join(file, part)
        const stat = lstatSync(file, { throwIfNoEntry: false })
        if (stat?.isSymbolicLink()) throw new Error('Refusing symbolic link: ' + file)
        if (stat && file !== join(target, name) && !stat.isDirectory())
          throw new Error('Expected directory: ' + file)
      }
      if (lstatSync(file, { throwIfNoEntry: false })) console.log('keep   ' + name)
      else pending.push(name)
    }
    for (const file of pending) console.log('create ' + file)
    if (!pending.includes('package.json'))
      console.log(
        'Kept package.json. Ensure fyrqo@^' +
          version +
          ', typescript and @types/bun are installed. Run bunx fyrqo doctor.',
      )
    if (dryRun || !pending.length) return
    const created: string[] = []
    try {
      for (const name of pending) {
        const file = join(target, name)
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, readFileSync(join(stage, name)), {
          flag: 'wx',
          mode: lstatSync(join(stage, name)).mode & 0o777,
        })
        created.push(file)
      }
    } catch (error) {
      for (const file of created) rmSync(file, { force: true })
      throw error
    }
    console.log(
      'Created ' + target + '. Review the files, then use bunx fyrqo dev after installation.',
    )
    if (!options.template)
      console.log('Use --include and --exclude on a build to select routes for each deployment.')
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}
