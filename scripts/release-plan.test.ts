/**
 * What a release still has to do (scripts/release-plan.ts), and what npm, crates.io and GitHub answer when they are
 * asked for it (scripts/registries.ts). `fetch` is a stand-in: nothing leaves this machine.
 */
import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { packages } from './publish.ts'
import { crateChecksum, npmIntegrity, releaseAssets } from './registries.ts'
import { changesetsWait, crates, id, plan, releaseFiles } from './release-plan.ts'

const NPM = 'https://registry.npmjs.org'
const CRATES = 'https://crates.io/api/v1/crates'
const GITHUB = 'https://api.github.com/repos/fyrqo/fyrqo'
const real = globalThis.fetch
const dirs: string[] = []

/** Answers each address from `answers` (a value as JSON, a number as that status), any other with a 404. */
function serve(answers: Record<string, unknown>): string[] {
  const asked: string[] = []
  globalThis.fetch = Object.assign(
    async (input: string | URL | Request) => {
      const url = String(input)
      asked.push(url)
      const known = answers[url]
      const answer = Array.isArray(known) ? known.shift() : known
      if (typeof answer === 'number') return new Response(null, { status: answer })
      return answer === undefined ? new Response(null, { status: 404 }) : Response.json(answer)
    },
    { preconnect: real.preconnect },
  )
  return asked
}

afterEach(() => {
  globalThis.fetch = real
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A checkout with the two npm packages and three crates, one of them not published. */
function checkout(files: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-plan-'))
  dirs.push(root)
  const all = {
    'packages/create-fyrqo/package.json': '{ "name": "create-fyrqo", "version": "0.11.9" }',
    'packages/fyrqo/package.json': '{ "name": "fyrqo", "version": "0.23.0" }',
    'packages/internal/package.json': '{ "name": "internal", "version": "1.0.0", "private": true }',
    'Cargo.toml': '[workspace]\nmembers = ["crates/*"]\n[workspace.package]\nversion = "0.23.0"\n',
    // By the alphabet it would come before the crate it needs.
    'crates/a/Cargo.toml':
      '[package]\nname = "edge"\nversion.workspace = true\n[target.\'cfg(unix)\'.dependencies]\nfyrqo.workspace = true\n',
    'crates/b/Cargo.toml': '[package]\nname = "fyrqo"\nversion.workspace = true\n',
    'crates/c/Cargo.toml': '[package]\nname = "fyrqo-bench"\nversion = "0.0.0"\npublish = false\n',
    '.changeset/README.md': '---\n"fyrqo": minor\n---\nHow to write one',
    ...files,
  }
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  return root
}

const CHANGESET = { '.changeset/new.md': '---\n"fyrqo": minor\n---\n\nSomething new\n' }
const files = [
  'fyrqo-0.23.0.tgz',
  'fyrqo-0.23.0.cdx.json',
  'fyrqo-0.23.0.crate',
  'fyrqo-0.23.0.crate.cdx.json',
  'edge-0.23.0.crate',
  'edge-0.23.0.crate.cdx.json',
]
/** Everything of 0.23.0 is out. */
const out = {
  [`${NPM}/fyrqo/0.23.0`]: { dist: { integrity: 'sha512-a' } },
  [`${NPM}/create-fyrqo/0.11.9`]: { dist: { integrity: 'sha512-b' } },
  [`${CRATES}/fyrqo/0.23.0`]: { version: { checksum: 'aa' } },
  [`${CRATES}/edge/0.23.0`]: { version: { checksum: 'bb' } },
  [`${GITHUB}/releases/tags/fyrqo%400.23.0`]: { assets: files.map((name) => ({ name })) },
  [`${GITHUB}/releases/tags/create-fyrqo%400.11.9`]: {
    assets: [{ name: 'create-fyrqo-0.11.9.tgz' }, { name: 'create-fyrqo-0.11.9.cdx.json' }],
  },
}
const nothing = { version: false, releases: [], npm: [], crates: [] }

describe('what a release consists of', () => {
  test('the public packages and crates, dependencies first; new apps need the fyrqo they name', () => {
    const root = checkout()
    expect(packages(root).map(id)).toEqual(['fyrqo@0.23.0', 'create-fyrqo@0.11.9'])
    expect(crates(root).map(id)).toEqual(['fyrqo@0.23.0', 'edge@0.23.0'])
  })

  test("the crates' files go with fyrqo's release", () => {
    const root = checkout()
    const [fyrqo, create] = packages(root).map((p) => releaseFiles(p, root))
    expect(fyrqo).toEqual(files)
    expect(create).toEqual(['create-fyrqo-0.11.9.tgz', 'create-fyrqo-0.11.9.cdx.json'])
  })

  test("this repository's own: every crate, at fyrqo's version, after those it depends on", () => {
    const root = join(import.meta.dir, '..')
    const all = crates()
    const names = all.map((c) => c.name)
    const folders = readdirSync(join(root, 'crates')).map((name) => `crates/${name}`)
    expect(all.map((c) => c.dir).sort()).toEqual(folders.sort())
    expect(readFileSync(join(root, 'Cargo.toml'), 'utf8')).toContain(`"${all[0]?.version}"`)
    const [fyrqo] = packages()
    for (const crate of all) {
      expect(`${crate.name} ${crate.version}`).toBe(`${crate.name} ${fyrqo?.version}`)
      for (const dep of crate.deps.filter((d) => names.includes(d)))
        expect(names.indexOf(dep)).toBeLessThan(names.indexOf(crate.name))
    }
  })

  test('a changeset waits when it names a package', () => {
    expect(changesetsWait(checkout())).toBe(false)
    expect(changesetsWait(checkout(CHANGESET))).toBe(true)
    expect(changesetsWait(checkout({ '.changeset/none.md': '---\n---\n\nNo release\n' }))).toBe(
      false,
    )
  })
})

describe('the plan', () => {
  test('is empty when the GitHub releases are complete, also while npm does not show a version yet', async () => {
    const releases = Object.entries(out).filter(([url]) => url.startsWith(GITHUB))
    const asked = serve(Object.fromEntries(releases))
    expect(await plan({ commit: 'c', root: checkout() })).toEqual(nothing)
    expect(asked.sort()).toEqual(releases.map(([url]) => url).sort())
  })

  test('holds everything of a version that is new', async () => {
    serve({})
    expect(await plan({ commit: 'c', root: checkout() })).toEqual({
      version: false,
      releases: ['fyrqo@0.23.0', 'create-fyrqo@0.11.9'],
      npm: ['fyrqo@0.23.0', 'create-fyrqo@0.11.9'],
      crates: ['fyrqo@0.23.0', 'edge@0.23.0'],
    })
  })

  test('holds only what is missing of a release that stopped half way', async () => {
    const tags = [
      `${GITHUB}/releases/tags/fyrqo%400.23.0`,
      `${GITHUB}/releases/tags/create-fyrqo%400.11.9`,
    ]
    const without = async (urls: string[], more = {}) => {
      const rest = Object.entries(out).filter(([url]) => !urls.includes(url))
      const asked = serve({ ...Object.fromEntries(rest), ...more })
      return { asked, todo: await plan({ commit: 'c', root: checkout() }) }
    }
    // At the second package: nothing that comes after npm was made either.
    const crateUrls = [`${CRATES}/fyrqo/0.23.0`, `${CRATES}/edge/0.23.0`]
    const { todo } = await without([`${NPM}/create-fyrqo/0.11.9`, ...crateUrls, ...tags])
    expect(todo).toEqual({
      version: false,
      releases: ['fyrqo@0.23.0', 'create-fyrqo@0.11.9'],
      npm: ['create-fyrqo@0.11.9'],
      crates: ['fyrqo@0.23.0', 'edge@0.23.0'],
    })
    // At the second crate: fyrqo's GitHub release was made without the crates.
    const assets = files.filter((name) => !name.endsWith('.crate')).map((name) => ({ name }))
    const crate = await without([`${CRATES}/edge/0.23.0`], { [`${tags[0]}`]: { assets } })
    expect(crate.todo).toEqual({ ...nothing, releases: ['fyrqo@0.23.0'], crates: ['edge@0.23.0'] })
    // At the last GitHub release, which has no crates.
    const last = await without(tags.slice(1))
    expect(last.todo).toEqual({ ...nothing, releases: ['create-fyrqo@0.11.9'] })
    expect(last.asked.filter((url) => url.startsWith(CRATES))).toEqual([])
  })

  test('holds a release that lacks a file', async () => {
    const tag = `${GITHUB}/releases/tags/fyrqo%400.23.0`
    serve({ ...out, [tag]: { assets: files.slice(1).map((name) => ({ name })) } })
    expect(await plan({ commit: 'c', root: checkout() })).toEqual({
      ...nothing,
      releases: ['fyrqo@0.23.0'],
    })
  })

  test('is the version change alone while changesets wait, and only at the tip of main', async () => {
    const asked = serve({ [`${GITHUB}/git/ref/heads/main`]: { object: { sha: 'c' } } })
    const root = checkout(CHANGESET)
    expect(await plan({ commit: 'c', root })).toEqual({ ...nothing, version: true })
    expect(await plan({ commit: 'older', root })).toEqual(nothing)
    expect(new Set(asked)).toEqual(new Set([`${GITHUB}/git/ref/heads/main`]))
  })

  test('is everything in a dry run, without asking', async () => {
    const asked = serve(out)
    const todo = await plan({ commit: 'c', root: checkout(CHANGESET), dryRun: true })
    expect(todo).toMatchObject({ version: true, npm: ['fyrqo@0.23.0', 'create-fyrqo@0.11.9'] })
    expect(todo.releases).toEqual(todo.npm)
    expect(todo.crates).toHaveLength(2)
    expect(asked).toEqual([])
  })

  test('is printed as job outputs, on main or as a dry run only', () => {
    const run = (env: Record<string, string>) => {
      const script = join(import.meta.dir, 'release-plan.ts')
      const { exitCode, stdout, stderr } = Bun.spawnSync(['bun', '--no-install', script], {
        env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
      })
      return { exitCode, lines: stdout.toString().trim().split('\n'), problem: stderr.toString() }
    }
    const { exitCode, lines } = run({ DRY_RUN: 'true', GITHUB_REF: 'refs/heads/try' })
    expect(exitCode).toBe(0)
    const [version, ...lists] = lines
    expect(version).toMatch(/^version=(true|false)$/)
    expect(lists.map((line) => line.split('=')[0])).toEqual(['releases', 'npm', 'crates'])
    for (const line of lists) expect(line).toMatch(/^\w+=\["[\w@.",-]+"\]$/)

    const refused = run({ GITHUB_REF: 'refs/heads/try' })
    expect(refused.exitCode).toBe(1)
    expect(refused.problem).toContain('Only main is released')
  })
})

describe('the registries', () => {
  test('a server that fails is asked again, one that refuses is not', async () => {
    const url = `${NPM}/fyrqo/0.23.0`
    const asked = serve({ [url]: [503, { dist: { integrity: 'sha512-a' } }] })
    expect(await npmIntegrity('fyrqo', '0.23.0')).toBe('sha512-a')
    expect(asked).toHaveLength(2)

    const refused = serve({ [`${CRATES}/fyrqo/0.23.0`]: 403 })
    await expect(crateChecksum('fyrqo', '0.23.0')).rejects.toThrow('status 403')
    expect(refused).toHaveLength(1)
  })

  test('what is not there is no error', async () => {
    serve({})
    expect(await npmIntegrity('@scope/name', '1.0.0')).toBeUndefined()
    expect(await crateChecksum('fyrqo', '9.9.9')).toBeUndefined()
    expect(await releaseAssets('fyrqo@9.9.9')).toBeUndefined()
  })
})
