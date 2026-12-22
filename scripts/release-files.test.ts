/** The folder a release is made from (scripts/release-files.ts): which files, their texts and checksums. */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { packages } from './publish.ts'
import { collect, others } from './release-files.ts'
import { id, releaseFiles } from './release-plan.ts'
import { changelogSection } from './version.ts'

const real = globalThis.fetch
const dirs: string[] = []
const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'fyrqo-files-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  globalThis.fetch = real
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** Collects releases of this repository from stand-ins for the packed files: each holds its own name. */
function made(ids: string[]): string {
  const from = temp()
  for (const p of packages())
    for (const name of releaseFiles(p)) writeFileSync(join(from, name), name)
  const to = temp()
  collect(to, ids, [temp(), from])
  return to
}
const [fyrqo, create] = packages()
if (!fyrqo || !create) throw new Error('Expected fyrqo and create-fyrqo')

test('a changelog section is what stands between two versions', () => {
  const log = '# fyrqo\n\n## 0.2.0\n\n### Minor Changes\n\n- a: One\n\n## 0.1.10\n\n- b: Two\n'
  expect(changelogSection(log, '0.2.0')).toBe('### Minor Changes\n\n- a: One')
  expect(changelogSection(log, '0.1.10')).toBe('- b: Two')
  // Not the section of another version that begins alike.
  expect(() => changelogSection(log, '0.1.1')).toThrow('no section for 0.1.1')
})

test('each release has its own folder and text, and every file its checksum', () => {
  const dir = made([id(fyrqo), id(create)])
  expect(readdirSync(dir).sort()).toEqual(
    [id(fyrqo), `${id(fyrqo)}.md`, id(create), `${id(create)}.md`, 'SHA256SUMS'].sort(),
  )
  for (const p of [fyrqo, create])
    expect(readdirSync(join(dir, id(p))).sort()).toEqual(releaseFiles(p).sort())
  const log = readFileSync(join(import.meta.dir, '..', fyrqo.dir, 'CHANGELOG.md'), 'utf8')
  expect(readFileSync(join(dir, `${id(fyrqo)}.md`), 'utf8').trim()).toBe(
    changelogSection(log, fyrqo.version),
  )
  // Read by the tool that reads them in the workflow. They cover all but themselves.
  const check = Bun.spawnSync(['sha256sum', '--check', '--strict', 'SHA256SUMS'], { cwd: dir })
  expect(check.exitCode).toBe(0)
  const lines = check.stdout.toString().trim().split('\n')
  expect(lines).toHaveLength(releaseFiles(fyrqo).length + releaseFiles(create).length + 2)
})

test('only the releases asked for, and none without all of its files', () => {
  const dir = made([id(create)])
  expect(readdirSync(dir).sort()).toEqual([id(create), `${id(create)}.md`, 'SHA256SUMS'].sort())
  const from = temp()
  mkdirSync(join(from, 'empty'))
  expect(() => collect(temp(), [id(create)], [from])).toThrow(
    `${id(create)}: no create-fyrqo-${create.version}.tgz was made`,
  )
})

describe('what is out already', () => {
  /** npm and crates.io have the files `made` stands in for, each as `change` makes it. */
  function published(change: (name: string) => string): void {
    const digest = (name: string, algorithm: 'sha256' | 'sha512', as: 'hex' | 'base64'): string =>
      new Bun.CryptoHasher(algorithm).update(change(name)).digest(as)
    globalThis.fetch = Object.assign(
      async (input: string | URL | Request) => {
        const { host, pathname } = new URL(String(input))
        const [version, name] = pathname.split('/').reverse()
        const integrity = `sha512-${digest(`${name}-${version}.tgz`, 'sha512', 'base64')}`
        const checksum = digest(`${name}-${version}.crate`, 'sha256', 'hex')
        const npm = host === 'registry.npmjs.org'
        return Response.json(npm ? { dist: { integrity } } : { version: { checksum } })
      },
      { preconnect: real.preconnect },
    )
  }

  test('has to be the same file', async () => {
    const dir = made([id(fyrqo)])
    published((name) => name)
    expect(await others(dir, [id(fyrqo)])).toEqual([])
    published((name) => (/^fyrqo-(server-)?\d/.test(name) ? `${name} of another commit` : name))
    expect(await others(dir, [id(fyrqo)])).toEqual([
      `${id(fyrqo)} on npm`,
      `fyrqo@${fyrqo.version} on crates.io`,
      `fyrqo-server@${fyrqo.version} on crates.io`,
    ])
  })

  test('or not there yet', async () => {
    const dir = made([id(fyrqo)])
    globalThis.fetch = Object.assign(async () => new Response(null, { status: 404 }), {
      preconnect: real.preconnect,
    })
    expect(await others(dir, [id(fyrqo)])).toEqual([])
  })
})
