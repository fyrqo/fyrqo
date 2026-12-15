/**
 * `fyrqo api diff <old> <new>` (RFC 0019 §4): the changes between two OpenAPI documents (files, URLs or packages),
 * each breaking or not. `--fail-on breaking` exits 1 when one is breaking, for CI; `--json` prints them as JSON.
 * Exit codes: 0 compared, 1 a breaking change with `--fail-on breaking`, 2 the command or a document is wrong.
 */
import { type ApiChange, diffDocuments, formatChanges } from '#openapi/diff'
import { loadDocument } from './clients.ts'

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
  if (sub !== 'diff') return { out: USAGE, code: 2 }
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
