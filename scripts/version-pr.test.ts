/**
 * The version pull request (scripts/version-pr.ts): what its job takes from the job that worked the change out, and
 * what it sends to GitHub, which a stand-in for `fetch` notes.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { BRANCH, description, MAX_TEXT, propose, refused, TITLE } from './version-pr.ts'

const BEFORE = {
  '.changeset/new.md': '---\n"fyrqo": minor\n---\n\nSomething new\n',
  'Cargo.toml':
    '[workspace.package]\nversion = "0.22.0"\n[workspace.dependencies]\nfyrqo = { path = "crates/fyrqo", version = "=0.22.0" }\nserde = "1"\n',
  'Cargo.lock':
    '[[package]]\nname = "base64"\nversion = "0.22.0"\nchecksum = "aa"\n\n[[package]]\nname = "fyrqo"\nversion = "0.22.0"\n',
  'bun.lock': '"packages/fyrqo": {\n  "name": "fyrqo",\n  "version": "0.22.0",\n}\n',
  'examples/basic/server/Cargo.toml': '[dependencies]\nfyrqo = "0.22"\n',
  'packages/fyrqo/package.json':
    '{\n  "name": "fyrqo",\n  "version": "0.22.0",\n  "dependencies": { "oxc-parser": "^0.162.0" }\n}\n',
  'packages/fyrqo/CHANGELOG.md': '# fyrqo\n\n## 0.22.0\n\n- old\n',
  'packages/create-fyrqo/package.json': '{\n  "name": "create-fyrqo",\n  "version": "0.11.8"\n}\n',
  'packages/create-fyrqo/CHANGELOG.md': '# create-fyrqo\n\n## 0.11.8\n\n- old\n',
  'packages/create-fyrqo/src/versions.ts': "export const FYRQO_VERSION = '0.22.0'\n",
  'scripts/registry.json': '{ ".changeset/new.md": {} }\n',
  'scripts/version-pr.ts': 'the script of main\n',
}
type Path = keyof typeof BEFORE

let root = ''
const git = (...args: string[]): string => {
  const r = Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd: root,
  })
  if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.toString().trim()
}
const write = (path: string, text: string): void => {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), text)
}
const edit = (path: Path, from: string, to: string): void => {
  const text = readFileSync(join(root, path), 'utf8')
  if (!text.includes(from)) throw new Error(`${path} has no ${from}`)
  write(path, text.replace(from, to))
}

/** Stages what `bun run version` changes, and then what `more` does. */
function stage(more: () => void = () => {}): void {
  rmSync(join(root, '.changeset/new.md'))
  for (const path of ['Cargo.toml', 'bun.lock', 'packages/fyrqo/package.json'] as const)
    write(path, BEFORE[path].replaceAll('0.22.0', '0.23.0'))
  edit('Cargo.lock', 'name = "fyrqo"\nversion = "0.22.0"', 'name = "fyrqo"\nversion = "0.23.0"')
  edit('packages/create-fyrqo/src/versions.ts', '0.22.0', '0.23.0')
  edit('examples/basic/server/Cargo.toml', '0.22', '0.23')
  edit('packages/create-fyrqo/package.json', '0.11.8', '0.11.9')
  edit('packages/fyrqo/CHANGELOG.md', '# fyrqo\n', '# fyrqo\n\n## 0.23.0\n\n- Something new\n')
  edit(
    'packages/create-fyrqo/CHANGELOG.md',
    '# create-fyrqo\n',
    '# create-fyrqo\n\n## 0.11.9\n\n- New apps\n',
  )
  write('scripts/registry.json', '{}\n')
  more()
  git('add', '--all')
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'fyrqo-version-pr-'))
  git('init', '--quiet', '-b', 'main')
  for (const [path, text] of Object.entries(BEFORE)) write(path, text)
  git('add', '--all')
  git('commit', '--quiet', '-m', 'main')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('the change', () => {
  test('of `bun run version` is taken, staged only or in the files as well', () => {
    stage()
    expect(refused(root)).toEqual([])
    // As the job that writes sees it: the patch is staged, the files are main's.
    const patch = join(root, '.git/version.patch')
    writeFileSync(patch, `${git('diff', '--cached', '--no-renames')}\n`)
    git('reset', '--quiet', '--hard')
    git('apply', '--cached', patch)
    expect(readFileSync(join(root, 'Cargo.toml'), 'utf8')).toBe(BEFORE['Cargo.toml'])
    expect(refused(root)).toEqual([])
  })

  test('is refused with a file that has no version in it', () => {
    stage(() => {
      write('scripts/version-pr.ts', 'another script\n')
      write('.github/workflows/new.yml', 'on: push\n')
      write('packages/fyrqo/src/index.ts', 'export {}\n')
    })
    expect(refused(root)).toEqual([
      '.github/workflows/new.yml: A 100644',
      'packages/fyrqo/src/index.ts: A 100644',
      'scripts/version-pr.ts: has no version',
    ])
  })

  test('is refused when a manifest or lock file changes in more than its versions', () => {
    const more = (change: () => void): string[] => {
      git('reset', '--quiet', '--hard')
      stage(change)
      return refused(root)
    }
    const manifest = 'packages/fyrqo/package.json'
    expect(more(() => edit(manifest, '^0.162.0', '^0.163.0'))).toEqual([
      `${manifest}: more than a version changes in line 4`,
    ])
    expect(
      more(() => edit(manifest, '"0.23.0",', '"0.23.0",\n  "scripts": { "postinstall": "x" },')),
    ).toEqual([`${manifest}: more than a version changes in line 4`])
    expect(more(() => edit('Cargo.lock', '"aa"', '"bb"'))).toEqual([
      'Cargo.lock: more than a version changes in line 4',
    ])
    expect(more(() => edit('Cargo.toml', 'serde = "1"\n', ''))).toEqual([
      'Cargo.toml: more than a version changes in line 5',
    ])
    expect(more(() => edit('Cargo.toml', '\nserde = "1"\n', ''))).toEqual([
      'Cargo.toml: more than a version changes in line 4',
    ])
    expect(() => more(() => edit(manifest, '"0.23.0"', '"1.0.0 || x"'))).toThrow('is no version')
  })

  test('is refused with a new changeset, a link or an executable', () => {
    stage(() => {
      write('.changeset/other.md', '---\n"fyrqo": major\n---\n')
      chmodSync(join(root, 'bun.lock'), 0o755)
      rmSync(join(root, 'packages/fyrqo/CHANGELOG.md'))
      symlinkSync('/etc/hostname', join(root, 'packages/fyrqo/CHANGELOG.md'))
    })
    expect(refused(root)).toEqual([
      '.changeset/other.md: a changeset is only deleted',
      'bun.lock: M 100755',
      'packages/fyrqo/CHANGELOG.md: T 120000',
    ])
  })
})

describe('the text', () => {
  test('says what each new version brings', () => {
    stage()
    const text = description(root)
    expect(text).toContain('# Releases\n\n## fyrqo@0.23.0\n\n- Something new\n\n')
    expect(text).toEndWith('## create-fyrqo@0.11.9\n\n- New apps')
    expect(text).not.toContain('- old')
  })

  test('names the changelogs instead when they are longer than GitHub takes', () => {
    stage(() => edit('packages/fyrqo/CHANGELOG.md', '- Something new', 'x'.repeat(MAX_TEXT)))
    const text = description(root)
    expect(text.length).toBeLessThan(MAX_TEXT)
    expect(text).toContain('## fyrqo@0.23.0\n\nToo long to show here: see `packages/fyrqo/')
  })
})

describe('the pull request', () => {
  const real = globalThis.fetch
  afterEach(() => {
    globalThis.fetch = real
  })
  const SHA = 'c'.repeat(40)
  const REF = `/git/ref/heads/${BRANCH}`

  /** GitHub, with `state` by path on top of an empty repository at this commit. Notes each request that writes. */
  function github(
    state: Record<string, unknown> = {},
  ): { method: string; path: string; body: unknown }[] {
    const sent: { method: string; path: string; body: unknown }[] = []
    const answers: Record<string, unknown> = {
      '/git/ref/heads/main': { object: { sha: git('rev-parse', 'HEAD') } },
      '/pulls': [],
      '/actions/workflows/ci.yml/runs': { total_count: 0 },
      ...state,
    }
    globalThis.fetch = Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        const path = new URL(String(input)).pathname.replace('/repos/fyrqo/fyrqo', '')
        const method = init?.method ?? 'GET'
        if (method === 'GET') {
          const answer = answers[path]
          return answer === undefined ? new Response(null, { status: 404 }) : Response.json(answer)
        }
        sent.push({ method, path, body: JSON.parse(String(init?.body)) })
        if (path === '/git/trees') return Response.json({ sha: git('write-tree') })
        if (path === '/git/commits') return Response.json({ sha: SHA })
        if (path.endsWith('/dispatches')) return new Response(null, { status: 204 })
        return Response.json({ html_url: 'https://github.test/pull/7' })
      },
      { preconnect: real.preconnect },
    )
    return sent
  }
  const send = (): Promise<string> => propose(git('rev-parse', 'HEAD'), 'fyrqo', root)

  test('is one commit on main, on its branch, and its CI is started', async () => {
    stage()
    const sent = github()
    expect(await send()).toBe(`https://github.test/pull/7 is at ${SHA}`)
    expect(sent.map((r) => `${r.method} ${r.path}`)).toEqual([
      'POST /git/trees',
      'POST /git/commits',
      'POST /git/refs',
      'POST /pulls',
      'POST /actions/workflows/ci.yml/dispatches',
    ])
    const [tree, commit, ref, pull, ci] = sent.map((r) => r.body)
    expect(tree).toMatchObject({ base_tree: git('rev-parse', 'HEAD^{tree}') })
    expect(tree).toHaveProperty('tree.0', {
      path: '.changeset/new.md',
      mode: '100644',
      type: 'blob',
      sha: null,
    })
    expect(tree).toHaveProperty('tree.1', {
      path: 'Cargo.lock',
      mode: '100644',
      type: 'blob',
      content: `${git('show', ':Cargo.lock')}\n`,
    })
    expect(commit).toEqual({
      message: TITLE,
      tree: git('write-tree'),
      parents: [git('rev-parse', 'HEAD')],
    })
    expect(ref).toEqual({ ref: `refs/heads/${BRANCH}`, sha: SHA })
    expect(pull).toEqual({ title: TITLE, body: description(root), head: BRANCH, base: 'main' })
    expect(ci).toEqual({ ref: BRANCH })
  })

  test('that is open gets the new change and text', async () => {
    stage()
    const old = { tree: { sha: 'a'.repeat(40) }, parents: [{ sha: 'b'.repeat(40) }] }
    const sent = github({
      [REF]: { object: { sha: 'old' } },
      '/git/commits/old': old,
      '/pulls': [{ number: 7 }],
    })
    await send()
    expect(sent.map((r) => `${r.method} ${r.path}`).slice(2, 4)).toEqual([
      `PATCH /git/refs/heads/${BRANCH}`,
      'PATCH /pulls/7',
    ])
    expect(sent[2]?.body).toEqual({ sha: SHA, force: true })
    expect(sent[3]?.body).toEqual({ title: TITLE, body: description(root) })
  })

  test('that has this change already keeps its commit, and the CI that ran on it', async () => {
    stage()
    const tip = { tree: { sha: git('write-tree') }, parents: [{ sha: git('rev-parse', 'HEAD') }] }
    const sent = github({
      [REF]: { object: { sha: 'tip' } },
      '/git/commits/tip': tip,
      '/pulls': [{ number: 7 }],
      '/actions/workflows/ci.yml/runs': { total_count: 1 },
    })
    expect(await send()).toEndWith('is at tip')
    expect(sent.map((r) => r.path)).toEqual(['/pulls/7'])
  })

  test('is left to the run of a newer commit once main has one', async () => {
    stage()
    const sent = github({ '/git/ref/heads/main': { object: { sha: 'newer' } } })
    expect(await send()).toContain('the run of newer makes the version change')
    expect(sent).toEqual([])
  })
})
