/**
 * Which CI areas a change touches, so each workflow job runs only when it has something to check.
 *
 *   bun scripts/affected.ts <base ref>           prints `ts=…`, `rust=…`, `docs=…` (for $GITHUB_OUTPUT)
 *   bun scripts/affected.ts --green <commit>…    the same, against the first of these commits HEAD is built on
 *
 * A push is compared with the newest commit whose own CI run was green (`--green`, newest first), not with the
 * commit before it: what a failed or cancelled run left unchecked is then checked by the next one.
 * Anything unknown, a workflow change, no base or a failed diff (shallow clone) means "all".
 */
export interface Areas {
  /** TS packages, examples, e2e, scripts: lint, typecheck, unit/browser/adapter tests, sizes. */
  ts: boolean
  /** Crates and everything generated into them: cargo fmt/clippy/test, wasm, publish dry-run. */
  rust: boolean
  /** The user docs (docs/guide): their samples, the generated config table, and a site rebuild. */
  docs: boolean
}

const ALL: Areas = { ts: true, rust: true, docs: true }

/** Shared by both runtimes: a change here must be checked on both sides. */
const BOTH = [
  /^packages\/fyrqo\/spec\//,
  /^packages\/fyrqo\/(src|test)\/(spec|config)\//,
  /^packages\/fyrqo\/src\/compiler\/rust\//,
  /^packages\/fyrqo\/src\/cli\/(rust|crates|sbom)\.ts$/,
  /^packages\/fyrqo\/(src|test)\/adapters\/(rust|cloudflare)\//,
  /^packages\/fyrqo\/(src|test)\/targets\/tauri\//,
  /^examples\//,
  /^e2e\/(server|runtimes)\//,
  /^scripts\/(rust-parity|gen-defaults|affected|reproducible|sbom)\.ts$/,
]
const RUST = [/^crates\//, /^Cargo\.(toml|lock)$/, /^\.cargo\//, /^rust-toolchain/]
const TS = [
  /^recipes\//,
  /^packages\//,
  /^e2e\//,
  /^scripts\//,
  /^package\.json$/,
  /^bun\.lock$/,
  /^tsconfig.*\.json$/,
  /^biome\.json$/,
  /^lighthouserc\.json$/,
  /^lefthook\.yml$/,
  /^\.changeset\//,
]
const DOCS = [/^docs\/guide\//]
/** The page whose commands `e2e/guide-hosts.test.ts` runs. */
const COMMANDS = /^docs\/guide\/deployment\.md$/
/** Text nothing builds from. */
const INERT = [
  /\.md$/,
  /^LICENSE$/,
  /^brand\//,
  /^\.github\/(ISSUE_TEMPLATE|CODEOWNERS|PULL_REQUEST)/,
]

export function affected(files: string[]): Areas {
  const out: Areas = { ts: false, rust: false, docs: false }
  for (const f of files) {
    const any = (rules: RegExp[]): boolean => rules.some((r) => r.test(f))
    if (any(DOCS)) {
      out.docs = true
      if (COMMANDS.test(f)) out.ts = true
    } else if (any(BOTH)) {
      out.ts = true
      out.rust = true
    } else if (any(RUST)) out.rust = true
    else if (any(TS)) out.ts = true
    else if (!any(INERT)) return ALL // workflows, root config, anything new: check everything
  }
  return out
}

/** Runs git; its output, or `undefined` when it failed. */
function git(...args: string[]): string | undefined {
  const r = Bun.spawnSync(['git', ...args], { stderr: 'ignore' })
  return r.exitCode === 0 ? r.stdout.toString().trim() : undefined
}

/** The first of these commits HEAD is built on. HEAD itself is not one: its run again would check nothing. */
function builtOn(commits: string[]): string | undefined {
  const head = git('rev-parse', 'HEAD')
  return commits.find((c) => c !== head && git('merge-base', '--is-ancestor', c, 'HEAD') === '')
}

if (import.meta.main) {
  const [first, ...rest] = process.argv.slice(2)
  const base = first === '--green' ? builtOn(rest) : first
  const files = base ? git('diff', '--name-only', '--no-renames', `${base}...HEAD`) : undefined
  console.error(files === undefined ? 'No base to compare with: everything' : `Against ${base}`)
  const areas = files === undefined ? ALL : affected(files.split('\n').filter(Boolean))
  for (const [k, v] of Object.entries(areas)) console.log(`${k}=${v}`)
}
