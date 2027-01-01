/** Every sample of the guide holds, and the check names the page, the line and the reason of one that does not. */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildDeclarations } from './api-docs.ts'
import { check, guidePages, samplesOf } from './guide-samples.ts'

const folders: string[] = []
// The folders hold whole projects: removing them takes its time on a busy machine.
afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true })
}, 60_000)

// What the samples import is typed by this checkout's sources.
beforeAll(buildDeclarations, 60_000)

/** The problems of the pages, as the command prints them. */
async function problems(pages: Map<string, string>): Promise<string[]> {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'fyrqo-guide-')))
  folders.push(folder)
  const found = await check(pages, folder)
  return found.map(({ page, line, reason }) => `${page}:${line}: ${reason}`)
}

test('every sample of the guide holds', async () => {
  expect(await problems(guidePages())).toEqual([])
}, 240_000)

test('the samples that cannot hold yet only become fewer', () => {
  const marks = [...guidePages()].flatMap(([page, text]) =>
    samplesOf(page, text).flatMap(({ mark }) => mark ?? []),
  )
  const count = (mark: string): number => marks.filter((m) => m === mark).length
  // Fewer is the point: write the new number here. A sample that joins them needs a reason no code can remove.
  expect({ unchecked: count('not checked'), typescript: count('TypeScript runtime only') }).toEqual(
    {
      unchecked: 0,
      typescript: 9,
    },
  )
})

/** A page of the guide with `right` changed to `wrong`, and the lines that name it: its own, its sample's first. */
function broken(name: string, right: string, wrong: string) {
  const [[page, before] = ['', '']] = guidePages([name])
  const at = before.indexOf(right)
  if (at < 0) throw new Error(`docs/guide/${page} has no "${right}"`)
  const text = before.replace(right, () => wrong)
  const line = text.slice(0, at + wrong.length).split('\n').length
  const starts = samplesOf(page, text).map((sample) => sample.line)
  return { page, text, lines: [line, Math.max(...starts.filter((start) => start <= line))] }
}

test.each([
  [
    'a method that does not exist',
    'jobs',
    'ctx.kv.set(',
    'ctx.kv.write(',
    /TS\d+: Property 'write' does not exist/,
  ],
  [
    'a name nothing has',
    'jobs',
    'export default job(',
    'export default task(',
    /task is not defined/,
  ],
  ['an option nothing reads', 'pwa', 'icon:', 'icons:', /unknown option/],
  [
    'a page without its component',
    'sessions',
    'export default ({ data }',
    'export const Account = ({ data }',
    /without a component/,
  ],
  ['a test that fails', 'testing', ".toBe('ok')", ".toBe('no')", /bun test: .*toBe/],
  [
    'code that is not portable',
    'jobs',
    'String(lastInsertRowid)',
    // The transaction keeps the handler in Rust, so it can't stay JavaScript as a whole.
    'await ctx.db.transaction(async () => structuredClone(String(lastInsertRowid)))',
    /src\/routes\/api\/orders\/\+server\.ts:\d+/,
  ],
  [
    'code that stays JavaScript for another reason than a package',
    'rust-backend',
    'await marked.parse(post.excerpt) }',
    "post.excerpt.replace(/a(?=b)/, 'b') }",
    /stays JavaScript: .*replace/,
  ],
  [
    'a command nothing has',
    'cli',
    'fyrqo build web',
    'fyrqo bild web',
    /fyrqo has no command "bild"/,
  ],
  ['a flag nothing reads', 'cli', '--adapter static', '--adaptor static', /adaptor/],
  [
    'a variable nothing reads',
    'cli',
    'FYRQO_JOBS',
    'FYRQO_JOB_MODE',
    /nothing reads the variable FYRQO_JOB_MODE/,
  ],
  ['data that does not parse', 'security', '"version": 1,', '"version": 1', /not json/],
  [
    'a comment that is out of date',
    'jobs',
    '```ts title="src/hooks.ts"\nimport',
    '<!-- not checked: soon -->\n```ts title="src/hooks.ts"\nimport',
    /this sample holds: remove the comment "not checked"/,
  ],
  [
    'a comment on the Rust runtime that is out of date',
    'jobs',
    '```ts title="src/hooks.ts"\nimport',
    '<!-- TypeScript runtime only: soon -->\n```ts title="src/hooks.ts"\nimport',
    /this sample holds: remove the comment "TypeScript runtime only"/,
  ],
] as const)(
  'a sample with %s is named',
  async (_, name, right, wrong, reason) => {
    const { page, text, lines } = broken(name, right, wrong)
    const [found = ''] = await problems(new Map([[page, text]]))
    expect(found).toMatch(reason)
    expect(lines).toContain(Number(found.split(':')[1]))
  },
  60_000,
)
