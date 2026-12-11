/**
 * A feature and its docs change together (AGENTS.md): a pull request that adds a minor or major changeset must
 * change docs/guide too. Docs that need no change say so in the changeset, with the reason:
 * `<!-- docs: none, <reason> -->` (an HTML comment, so it stays out of the published changelog).
 *
 *   bun scripts/feature-docs.ts <base ref>   exits 1 listing the changesets with no docs change
 */
import { readFileSync } from 'node:fs'

export interface Change {
  /** git's status letter: `A` added, `M` modified, `D` deleted, … */
  status: string
  path: string
}

const CHANGESET = /^\.changeset\/(?!README)[^/]+\.md$/
const NO_DOCS = /<!--\s*docs:\s*none,\s*\S[^>]*-->/

/**
 * The bump levels a changeset's frontmatter asks for: `"fyrqo": minor` → `['minor']`. Parsed as YAML,
 * as Changesets parses it, so quoted levels (`'minor'`) and trailing comments count too. Frontmatter
 * that isn't a map of package names to levels is reported as `invalid`: never silently a patch.
 */
export function bumps(changeset: string): string[] {
  const front = /^---\r?\n([\s\S]*?)\r?\n?---/.exec(changeset)?.[1]
  if (front === undefined) return []
  let data: unknown
  try {
    data = Bun.YAML.parse(front)
  } catch {
    return ['invalid']
  }
  if (data === null || data === undefined) return []
  if (typeof data !== 'object' || Array.isArray(data)) return ['invalid']
  return Object.values(data).map((v) =>
    v === 'major' || v === 'minor' || v === 'patch' || v === 'none' ? v : 'invalid',
  )
}

/** The changesets this change adds that announce a feature without touching docs/guide. */
export function undocumented(changes: Change[], read: (path: string) => string): string[] {
  if (changes.some((c) => c.path.startsWith('docs/guide/'))) return []
  return changes
    .filter((c) => c.status.startsWith('A') && CHANGESET.test(c.path))
    .filter((c) => {
      const text = read(c.path)
      return bumps(text).some((b) => b !== 'patch' && b !== 'none') && !NO_DOCS.test(text)
    })
    .map((c) => c.path)
}

if (import.meta.main) {
  const base = process.argv[2]
  if (!base) {
    console.error('usage: bun scripts/feature-docs.ts <base ref>')
    process.exit(2)
  }
  const diff = Bun.spawnSync(['git', 'diff', '--name-status', '--no-renames', base, 'HEAD'])
  if (diff.exitCode !== 0) {
    console.error(`feature-docs: git diff ${base} failed: ${diff.stderr.toString().trim()}`)
    process.exit(2)
  }
  const changes = diff.stdout
    .toString()
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [status = '', path = ''] = line.split('\t')
      return { status, path }
    })
  const missing = undocumented(changes, (path) => readFileSync(path, 'utf8'))
  if (missing.length) {
    console.error(
      `A feature changes the docs in the same pull request. These changesets add a feature, but docs/guide is unchanged:\n${missing.map((m) => `  ${m}`).join('\n')}\nUpdate docs/guide, or say why no docs change is needed in the changeset: <!-- docs: none, <reason> -->`,
    )
    process.exit(1)
  }
}
