/**
 * `fyrqo api diff <old> <new>` (RFC 0019 §4): the changes between two OpenAPI documents (files, URLs or packages),
 * each breaking or not. `--fail-on breaking` exits 1 when one is breaking, for CI; `--json` prints them as JSON.
 * Exit codes: 0 compared, 1 a breaking change with `--fail-on breaking`, 2 the command or a document is wrong.
 */
import { OPENAPI_PATH } from '#config/defaults'
import { type ApiChange, diffDocuments, formatChanges } from '#openapi/diff'
import { loadDocument, sourceKind } from './clients.ts'

/** What `fyrqo api` prints and exits with. */
export interface ApiCommandResult {
  out: string
  code: 0 | 1 | 2
}

const USAGE = 'Usage: fyrqo api diff <old> <new> [--fail-on breaking] [--json]'
/** The flags that take a value: theirs isn't a document. */
const VALUED = ['--fail-on', '--root', '--port', '--runtime', '--include', '--exclude', '--cf-env']

/** Runs `fyrqo api <args>` from `cwd`; documents are read from there. */
export async function apiCommand(
  args: string[],
  cwd: string,
  fetcher?: typeof fetch,
): Promise<ApiCommandResult> {
  const [sub, ...rest] = args
  if (sub === 'verify') return verify(rest, cwd, fetcher)
  if (sub !== 'diff') return { out: USAGE, code: 2 }
  for (const [i, argument] of rest.entries()) {
    if (!argument.startsWith('-') || argument === '--json') continue
    const [name] = argument.split('=', 1)
    if (!name || !VALUED.includes(name)) return { out: USAGE, code: 2 }
    if (argument.includes('=')) rest.splice(i, 1, name, argument.slice(name.length + 1))
  }
  if (rest.filter((arg) => arg === '--fail-on').length > 1) return { out: USAGE, code: 2 }
  const at = rest.indexOf('--fail-on')
  const failOn = at >= 0 ? rest[at + 1] : undefined
  if (at >= 0 && failOn !== 'breaking')
    return { out: `--fail-on takes \`breaking\`\n${USAGE}`, code: 2 }
  const docs = rest.filter((a, i) => !a.startsWith('-') && !VALUED.includes(rest[i - 1] ?? ''))
  const [before, after] = docs
  if (docs.length !== 2 || before === undefined || after === undefined)
    return { out: USAGE, code: 2 }
  let changes: ApiChange[]
  try {
    const [a, b] = await Promise.all([
      loadDocument(before, cwd, fetcher).catch((e: unknown) => Promise.reject(named(before, e))),
      loadDocument(after, cwd, fetcher).catch((e: unknown) => Promise.reject(named(after, e))),
    ])
    changes = diffDocuments(a.doc, b.doc)
  } catch (e) {
    return { out: e instanceof Error ? e.message : String(e), code: 2 }
  }
  const breaking = changes.filter((c) => c.breaking).length
  const out = rest.includes('--json')
    ? JSON.stringify({ breaking, nonBreaking: changes.length - breaking, changes }, null, 2)
    : formatChanges(changes)
  return { out, code: failOn && breaking > 0 ? 1 : 0 }
}

const named = (spec: string, e: unknown): Error =>
  new Error(`${spec}: ${e instanceof Error ? e.message : String(e)}`)

type Document = Record<string, unknown>

/** Expected documents always come from the caller's checkout, even for an online check. */
async function compareContracts(
  specs: string[],
  root: string,
  doc: Document,
): Promise<ApiChange[]> {
  const changes: ApiChange[] = []
  for (const spec of specs) {
    if (!spec.trim() || sourceKind(spec) === 'url')
      throw new Error('Contracts must name a local file or installed package.')
    const { doc: expected } = await loadDocument(spec, root).catch((e: unknown) =>
      Promise.reject(named(spec, e)),
    )
    if (!diffDocuments(expected, {}).length)
      throw new Error(`${spec}: the contract document has no operations.`)
    for (const change of diffDocuments(expected, doc)) {
      if (change.breaking) changes.push({ ...change, at: `${spec}: ${change.at}` })
    }
  }
  return changes
}

/** Require a service to honor each contract, without turning on a public OpenAPI route. */
export async function checkImplementations(
  specs: string[],
  root: string,
  doc: Document,
): Promise<void> {
  const changes = await compareContracts(specs, root, doc)
  if (changes.length) throw new Error(`[fyrqo] api.implements:\n${formatChanges(changes)}`)
}

const VERIFY_USAGE = 'Usage: fyrqo api verify <url> --contracts <package-or-file> [--json]'
async function verify(
  args: string[],
  root: string,
  fetcher?: typeof fetch,
): Promise<ApiCommandResult> {
  const bad: ApiCommandResult = { out: VERIFY_USAGE, code: 2 }
  const specs: string[] = []
  let service: string | undefined
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--json') continue
    if (arg === '--contracts' || arg === '--root') {
      const spec = args[++i]
      if (!spec || spec.startsWith('-')) return bad
      if (arg === '--contracts') specs.push(spec)
    } else if (!arg || arg.startsWith('-') || service) return bad
    else service = arg
  }
  if (!service || sourceKind(service) !== 'url' || !specs.length) return bad
  try {
    const url = new URL(service)
    if (url.username || url.password || url.search || url.hash) return bad
    if (!/\.(json|ya?ml)$/i.test(url.pathname))
      url.pathname = url.pathname.replace(/\/+$/, '') + OPENAPI_PATH
    const { doc } = await loadDocument(url.href, root, fetcher)
    const changes = await compareContracts(specs, root, doc)
    return {
      code: changes.length ? 1 : 0,
      out: args.includes('--json')
        ? JSON.stringify({ breaking: changes.length, changes }, null, 2)
        : changes.length
          ? formatChanges(changes)
          : 'All contracts verified.',
    }
  } catch (error) {
    return { code: 2, out: error instanceof Error ? error.message : String(error) }
  }
}
