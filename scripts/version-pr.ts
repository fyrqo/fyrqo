/**
 * Opens the "chore: version packages" pull request, or brings it up to date, from the version change that is staged
 * in this checkout:
 *
 *   bun --no-install scripts/version-pr.ts --check   only checks what is staged, and prints the pull request's text
 *   bun --no-install scripts/version-pr.ts           commits it on top of main, and opens or updates the pull request
 *
 * `bun run version` runs installed packages, so a job of the Release workflow without write access runs it and hands
 * the change over as a patch. The job that runs this script may write: it installs nothing, stages the patch without
 * touching a file (`git apply --cached`), and refuses anything a version change does not consist of (`refused`).
 *
 * The commit is made through GitHub's API, which signs it, and the branch moves once. GitHub holds back the checks of a
 * pull request that a workflow made until somebody approves them, and only those count for the merge. CI is started on
 * the branch here all the same: it keeps what it passes, so the approved run has little left to do.
 */
import { join } from 'node:path'
import { record, records } from '../packages/fyrqo/src/config/guards.ts'
import { type Pkg, packages } from './publish.ts'
import { fromGitHub, toGitHub } from './registries.ts'
import { id } from './release-plan.ts'
import { CARGO_FILES, changelogSection } from './version.ts'

const ROOT = join(import.meta.dir, '..')
export const BRANCH = 'changeset-release/main'
export const TITLE = 'chore: version packages'
/** The longest text GitHub takes for a pull request. */
export const MAX_TEXT = 65_536

const INTRO = `Merging this pull request releases the versions below. Once CI has passed on \`main\`, the Release workflow publishes them to npm and crates.io and makes the GitHub releases, without another step.

**Before the merge,** press "Approve workflows to run" below: GitHub holds back the checks of a pull request that a workflow has opened. CI has run on this branch meanwhile, and these checks take over what it passed.

Not ready yet? Leave it open: every push to \`main\` with a changeset brings it up to date.`

/** The files whose versions a version change moves, and nothing else in them. */
const VERSIONED = [
  ...CARGO_FILES,
  'Cargo.lock',
  'bun.lock',
  'packages/{fyrqo,create-fyrqo}/package.json',
  'packages/create-fyrqo/src/versions.ts',
].map((pattern) => new Bun.Glob(pattern))
/** Text, and what CI makes again and compares: the page made from the changelog, and the test registry. */
const REWRITTEN = new Bun.Glob(
  '{packages/{fyrqo,create-fyrqo}/CHANGELOG.md,docs/guide/upgrading.md,scripts/registry.json}',
)
const CHANGESET = new Bun.Glob('.changeset/*.md')

/** Runs git in `root`; its output. */
function git(root: string, ...args: string[]): string {
  const r = Bun.spawnSync(['git', ...args], { cwd: root, stdout: 'pipe', stderr: 'pipe' })
  if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.toString()
}

/** A file as `HEAD` has it, or as it is staged. */
const read = (root: string, at: 'HEAD' | 'staged', path: string): string =>
  git(root, 'show', `${at === 'HEAD' ? at : ''}:${path}`)

/** The staged change: each file, its git mode, and whether it is modified (`M`), deleted (`D`), added (`A`), …. */
function staged(root: string): { path: string; mode: string; status: string }[] {
  const raw = git(root, 'diff', '--cached', '--raw', '--no-renames', '-z', 'HEAD').split('\0')
  const files = []
  // `:100644 100644 <blob> <blob> M`, then the path.
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const [, mode = '', , , status = ''] = (raw[i] ?? '').split(' ')
    files.push({ path: raw[i + 1] ?? '', mode, status })
  }
  return files
}

/** The packages whose version the staged change moves, each with the version before. */
export function moved(root = ROOT): (Pkg & { before: string })[] {
  const version = (at: 'HEAD' | 'staged', p: Pkg): string => {
    const manifest = record(JSON.parse(read(root, at, `${p.dir}/package.json`)))
    if (typeof manifest?.version === 'string' && /^\d+\.\d+\.\d+(-[\w.]+)?$/.test(manifest.version))
      return manifest.version
    throw new Error(`${p.dir}/package.json: ${JSON.stringify(manifest?.version)} is no version`)
  }
  return packages(root)
    .map((p) => ({ ...p, version: version('staged', p), before: version('HEAD', p) }))
    .filter((p) => p.version !== p.before)
}

/** What is staged beyond a version change, file by file. Nothing when it is one. */
export function refused(root = ROOT): string[] {
  // `0.22.0` becomes `0.23.0`, and the examples' `0.22` becomes `0.23`.
  const steps = moved(root).flatMap(({ before, version }) => {
    const minor = (v: string): string => v.split('.', 2).join('.')
    return [
      [before, version],
      [minor(before), minor(version)],
    ] as const
  })
  return staged(root).flatMap(({ path, mode, status }) => {
    if (CHANGESET.match(path)) return status === 'D' ? [] : `${path}: a changeset is only deleted`
    if (status !== 'M' || mode !== '100644') return `${path}: ${status} ${mode}`
    if (REWRITTEN.match(path)) return []
    if (!VERSIONED.some((pattern) => pattern.match(path))) return `${path}: has no version`
    const before = read(root, 'HEAD', path).split('\n')
    const after = read(root, 'staged', path).split('\n')
    const line = after.findIndex((text, i) => {
      const was = before[i] ?? ''
      return text !== was && !steps.some(([from, to]) => was.replaceAll(from, to) === text)
    })
    if (line < 0 && after.length === before.length) return []
    return `${path}: more than a version changes in line ${line < 0 ? after.length : line + 1}`
  })
}

/** The pull request's text: what merging it does, and what each new version's changelog says. */
export function description(root = ROOT): string {
  const text = (say: (p: Pkg) => string): string =>
    [INTRO, '# Releases', ...moved(root).map((p) => `## ${id(p)}\n\n${say(p)}`)].join('\n\n')
  const full = text((p) =>
    changelogSection(read(root, 'staged', `${p.dir}/CHANGELOG.md`), p.version),
  )
  if (full.length <= MAX_TEXT) return full
  return text((p) => `Too long to show here: see \`${p.dir}/CHANGELOG.md\` in this pull request.`)
}

/** A text of GitHub's answer, by its path. */
function at(answer: unknown, ...path: string[]): string {
  let value = answer
  for (const key of path) value = record(value)?.[key]
  if (typeof value === 'string') return value
  throw new Error(`GitHub's answer has no ${path.join('.')}: ${JSON.stringify(answer)}`)
}

/** Puts the staged change on the branch, as one commit on top of `parent`. Returns the branch's commit. */
async function commit(root: string, parent: string): Promise<string> {
  const tree = git(root, 'write-tree').trim()
  const ref = await fromGitHub(`/git/ref/heads/${BRANCH}`)
  if (ref) {
    // Run again: the branch may have this very change already.
    const tip = at(ref, 'object', 'sha')
    const now = record(await fromGitHub(`/git/commits/${tip}`))
    if (at(now, 'tree', 'sha') === tree && records(now?.parents)[0]?.sha === parent) return tip
  }
  const made = await toGitHub('POST', '/git/trees', {
    base_tree: git(root, 'rev-parse', `${parent}^{tree}`).trim(),
    tree: staged(root).map(({ path, status }) => ({
      path,
      mode: '100644',
      type: 'blob',
      ...(status === 'D' ? { sha: null } : { content: read(root, 'staged', path) }),
    })),
  })
  if (at(made, 'sha') !== tree) throw new Error('GitHub made another tree than the staged one')
  const body = { message: TITLE, tree, parents: [parent] }
  const sha = at(await toGitHub('POST', '/git/commits', body), 'sha')
  if (ref) await toGitHub('PATCH', `/git/refs/heads/${BRANCH}`, { sha, force: true })
  else await toGitHub('POST', '/git/refs', { ref: `refs/heads/${BRANCH}`, sha })
  return sha
}

/** Opens or updates the pull request for the change staged on top of `parent`, and starts its CI. */
export async function propose(parent: string, owner: string, root = ROOT): Promise<string> {
  const main = at(await fromGitHub('/git/ref/heads/main'), 'object', 'sha')
  if (main !== parent) return `main is past ${parent}: the run of ${main} makes the version change`
  const head = await commit(root, parent)
  const text = { title: TITLE, body: description(root) }
  const branch = encodeURIComponent(`${owner}:${BRANCH}`)
  const [open] = records(await fromGitHub(`/pulls?state=open&base=main&head=${branch}`))
  const pull = open
    ? await toGitHub('PATCH', `/pulls/${open.number}`, text)
    : await toGitHub('POST', '/pulls', { ...text, head: BRANCH, base: 'main' })
  const runs = '/actions/workflows/ci.yml/runs?event=workflow_dispatch&per_page=1'
  if (record(await fromGitHub(`${runs}&head_sha=${head}`))?.total_count === 0)
    await toGitHub('POST', '/actions/workflows/ci.yml/dispatches', { ref: BRANCH })
  return `${at(pull, 'html_url')} is at ${head}`
}

if (import.meta.main) {
  const problems = refused()
  if (problems.length > 0) {
    console.error(`::error::Not a version change%0A${problems.join('%0A')}`)
    process.exit(1)
  }
  const { GITHUB_SHA = '', GITHUB_REPOSITORY_OWNER = '' } = process.env
  if (process.argv.includes('--check')) console.log(description())
  else console.log(await propose(GITHUB_SHA, GITHUB_REPOSITORY_OWNER))
}
