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

/** The bump levels a changeset's frontmatter asks for: `"fyrqo": minor` → `['minor']`. */
export function bumps(changeset: string): string[] {
  const front = /^---\n([\s\S]*?)\n---/.exec(changeset)?.[1] ?? ''
  return [...front.matchAll(/:\s*(major|minor|patch)\s*$/gm)].map((m) => m[1] ?? '')
}

/** The changesets this change adds that announce a feature without touching docs/guide. */
export function undocumented(changes: Change[], read: (path: string) => string): string[] {
  if (changes.some((c) => c.path.startsWith('docs/guide/'))) return []
  return changes
    .filter((c) => c.status.startsWith('A') && CHANGESET.test(c.path))
    .filter((c) => {
      const text = read(c.path)
      return bumps(text).some((b) => b !== 'patch') && !NO_DOCS.test(text)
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
