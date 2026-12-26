/**
 * What a release changes for an app that is there already, as its changesets tell it: every paragraph that starts
 * with `Changes (<area>):`. `scripts/compare-release.ts` looks for the differences it finds in them, and the
 * "Upgrading" page is made from the same paragraphs (`scripts/gen-upgrading.ts`), so it cannot leave one out.
 *
 *   Changes (API): a download made with `file()` carries `x-content-type-options: nosniff`.
 *
 *   **What to do:** give each file its real type.
 *
 * The area is one of `AREAS`: whoever has no Rust in their app skips that part of the page.
 *
 * The pieces of `code` in it say which difference is meant: each has to be in it, in the app, the address, the name
 * of a header or either answer. `…` in one stands for anything on that line, and `at most 2 KB more` tells of less,
 * too. `What to do` is for what an app has to do: in the same paragraph or in one of the next, with the list below it.
 *
 * A paragraph and not a key of the front matter: Changesets reads every key there as the name of a package. And the
 * text is what moves into the changelog, where the check of the release itself finds it.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** One place where two versions of an app are not the same. */
export interface Difference {
  app: string
  /** What was asked (`GET`, `POST of a form`) or done (`fyrqo build`). */
  request: string
  address: string
  /** `status`, the name of a header, `body`, `file`, an app's `client code`, or the `result` of a command. */
  part: string
  old: string
  new: string
}

/** What a change belongs to, as a changeset names it, with its title on the "Upgrading" page, in the page's order. */
export const AREAS = {
  Pages: 'Pages, islands and elements',
  State: 'Signals and stores',
  Requests: 'Loaders, forms, hooks and sessions',
  API: 'API, schemas and realtime',
  Data: 'Data, files and jobs',
  Languages: 'Languages',
  Build: 'Build, commands and types',
  Servers: 'Servers',
  Hosts: 'Cloudflare, Vercel, Netlify, AWS Lambda and Deno',
  Apps: 'Tauri and PWA',
  Rust: 'The Rust runtime',
}
const AREA_NAMES = Object.keys(AREAS)

/** One `Changes (<area>):` paragraph. */
export interface Change {
  area: string
  what: string
  /** The paragraph about what to do, as it is written, or ''. */
  todo: string
}

const NOTHING = '(none)'

const CHANGES = /^Changes(?: \(([^)]*)\))?:\s*/
const TODO = /^\**What to do\b/

/** The `Changes (<area>):` paragraphs of a changeset or a changelog. */
export function changesIn(markdown: string): Change[] {
  const found: Change[] = []
  // In a changelog, the commit stands in front of an entry's first line, and two spaces in front of the others.
  for (const entry of markdown.split(/^(?=- [0-9a-f]{7,}: )|^#+ .*$/m)) {
    const text = /^- [0-9a-f]/.test(entry)
      ? entry.replace(/^- [0-9a-f]+: /, '').replace(/^ {2}/gm, '')
      : entry
    let open: Change | undefined
    const blocks = text.split(/\n\s*\n/).map((block) => block.trim())
    for (const [i, block] of blocks.entries()) {
      const [prefix = '', area = ''] = CHANGES.exec(block) ?? []
      if (prefix) {
        const [what = '', todo = ''] = block.slice(prefix.length).split(/\s+(?=\**What to do\b)/)
        open = { area, what: what.trim(), todo }
        found.push(open)
      } else if (open && !open.todo && TODO.test(block)) {
        // `What to do:` alone is the title of the list below it.
        open.todo = /:\**$/.test(block) ? `${block}\n\n${blocks[i + 1] ?? ''}` : block
      }
    }
  }
  return found
}

/** The versions in a changelog, the newest first, each with what it says. */
export function versionsIn(changelog: string): { version: string; text: string }[] {
  // Split at the headings: the title, a version, its text, the next version…
  const [, ...parts] = changelog.split(/^## (\S+)$/m)
  return parts.flatMap((version, i) => (i % 2 ? [] : [{ version, text: parts[i + 1] ?? '' }]))
}

const ROOT = join(import.meta.dir, '..')

/** Every change since `version`: of the changesets that wait, and of the changelog's newer entries. */
export function changesSince(version: string, root = ROOT): Change[] {
  const dir = join(root, '.changeset')
  const waiting = readdirSync(dir)
    .filter((file) => file.endsWith('.md') && file !== 'README.md')
    .sort()
    .map((file) => readFileSync(join(dir, file), 'utf8'))
  const all = versionsIn(readFileSync(join(root, 'packages', 'fyrqo', 'CHANGELOG.md'), 'utf8'))
  const at = all.findIndex((entry) => entry.version === version)
  if (at < 0) throw new Error(`The changelog of fyrqo has no entry for ${version}`)
  return [...waiting, ...all.slice(0, at).map((entry) => entry.text)].flatMap(changesIn)
}

/** Finds a piece of `code` in a text, as whole words: `set` is not in `settings`. */
function finder(piece: string): RegExp {
  // The address of the first page, and not the slash of every other one.
  if (piece === '/') return /(?<![\w/])\/(?![\w/])/
  const parts = piece.split('…').map((text) => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'))
  const [start, end] = [/^\w/.test(piece), /\w$/.test(piece)]
  return new RegExp(`${start ? '\\b' : ''}${parts.join('.*?')}${end ? '\\b' : ''}`, 'i')
}

/**
 * The name a paragraph has to call a difference by, when it is a header, the client code, a script in a page or a
 * command: a word that happens to be in them does not mean them. The rest goes by what either side says.
 */
function nameOf({ part, request, old, new: now }: Difference): string | undefined {
  if (part === 'body') return /^<script\b/.test(old || now) ? '<script' : undefined
  // `fyrqo build` of "fyrqo build for rust", `tsc` of "tsc --noEmit".
  if (part === 'result') return /^\w+(?: \w+)?/.exec(request)?.[0]
  return ['status', 'file'].includes(part) ? undefined : part
}

/**
 * Whether a paragraph means this difference: all of its `code` is in it, and calls it by its name. What has none, and
 * what a command said, is told by a piece of it. A single word is not enough for that, as `null` is in many answers,
 * and neither is a tag for a whole page: the address has to stand beside it.
 */
export function names(change: Change, d: Difference): boolean {
  const code = [...change.what.matchAll(/(`+)(.+?)\1/g)].map(([, , piece = '']) => piece.trim())
  const isIn = (piece: string, text: string): boolean => {
    const [most, more] = [piece, text].map((t) => /\bat most ([\d.]+) KB more\b/.exec(t)?.[1])
    return most && more ? Number(more) <= Number(most) : finder(piece).test(text)
  }
  // A page has an island's data with its quotes escaped. People write it with plain ones.
  const sides = `${d.part}: ${d.old}\n${d.part}: ${d.new}`.replaceAll('&quot;', '"')
  const place = `${d.app} ${d.address}`
  if (!code.every((piece) => isIn(piece, `${place}\n${d.request}\n${sides}`))) return false
  const name = nameOf(d)
  if (name && !code.some((piece) => piece.toLowerCase().includes(name))) return false
  if (name && d.part !== 'result') return true
  const exact = /<body\b/.test(sides) ? place : `${place}\n${sides}`
  return (
    code.some((piece) => isIn(piece, sides)) &&
    code.some((piece) => /\W/.test(piece) && isIn(piece, exact))
  )
}

const isError = (status: string): boolean => Number(status) >= 400

/**
 * The change that tells each difference. An answer that became an error, or is none any more, is another answer: who
 * tells its status tells its headers and its body too.
 */
export function tellers(found: Difference[], changes: Change[]): Map<Difference, Change> {
  const answerOf = (d: Difference): string => JSON.stringify([d.app, d.request, d.address])
  const by = new Map<Difference, Change>()
  const answers = new Map<string, Change>()
  for (const d of found) {
    const change = changes.find((c) => names(c, d))
    if (!change) continue
    by.set(d, change)
    if (d.part === 'status' && isError(d.old) !== isError(d.new)) answers.set(answerOf(d), change)
  }
  for (const d of found) {
    const change = by.get(d) ?? answers.get(answerOf(d))
    if (change) by.set(d, change)
  }
  return by
}

/** The same difference wherever it was found. */
export interface Group {
  first: Difference
  all: Difference[]
}

export function groups(found: Difference[]): Group[] {
  const by = new Map<string, Group>()
  for (const d of found) {
    const key = JSON.stringify([d.part, d.old, d.new])
    const group = by.get(key) ?? { first: d, all: [] }
    group.all.push(d)
    by.set(key, group)
  }
  return [...by.values()]
}

const LONGEST = 240
const MOST_LINES = 12

/** Both texts from a little before the place where they begin to differ, at most `LONGEST` characters of each. */
function bothFrom(a: string, b: string): [string, string] {
  let same = 0
  while (same < Math.min(a.length, b.length) && a[same] === b[same]) same++
  const from = Math.max(a.length, b.length) > LONGEST ? Math.max(0, same - 40) : 0
  const cut = (text: string): string => {
    const piece = text.slice(from, from + LONGEST)
    const rest = text.length - from - piece.length
    return `${from ? '…' : ''}${piece}${rest > 0 ? `… (${text.length} characters)` : ''}`
  }
  return [cut(a), cut(b)]
}

/** The first lines of what a command said or of a list of files. */
function firstLines(text: string): string {
  const lines = text.split('\n')
  const more = lines.length - MOST_LINES
  return more > 0 ? [...lines.slice(0, MOST_LINES), `and ${more} more lines`].join('\n') : text
}

const list = (all: string[], most: number): string =>
  all.slice(0, most).join(', ') + (all.length > most ? ` and ${all.length - most} more` : '')

/** A difference as the check prints it: what differs, where it was found, and both sides. */
export function describe({ first, all }: Group, version: string): string {
  const places = new Map<string, Set<string>>()
  for (const d of all) {
    const place = `${d.app} ${d.address}`.trim()
    places.set(place, (places.get(place) ?? new Set<string>()).add(d.request))
  }
  const where = [...places].map(([place, asked]) => `${place} (${list([...asked], 3)})`)
  const width = Math.max(version.length, 'this tree'.length) + 2
  const side = (name: string, text: string): string =>
    `  ${name.padEnd(width)}${(text || NOTHING).replaceAll('\n', `\n${' '.repeat(width + 2)}`)}`
  const whole = first.part === 'result' || first.part === 'client code'
  const [old, now] = whole
    ? [firstLines(first.old), firstLines(first.new)]
    : bothFrom(first.old, first.new)
  return [`${first.part}: ${list(where, 4)}`, side(version, old), side('this tree', now)].join('\n')
}

/** What to do about differences no changeset tells. */
export const HOW_TO_TELL = `Is it meant? Then tell the people whose apps change: a paragraph in the changeset of that change, for example
  Changes (API): the answers of \`/api/files\` carry \`x-content-type-options: nosniff\`.
Each piece of \`code\` in it has to be in the difference: its app, address, header or either answer. \`…\` stands for
anything. A single word such as \`null\` needs the address beside it. What browsers load is \`client code\`, a script in
a page \`<script…>\`. A build that stops is \`fyrqo build\` with a piece of its message.
Add "**What to do:** …" when an app has something to do. See CONTRIBUTING.md.`

/**
 * What a release changes, by area: first what an app has to do something about, then what it only notices. An area no
 * release may use stops it, so no change gets lost.
 */
export function upgrading(changes: Change[]): string {
  const stranger = changes.find(({ area }) => !AREA_NAMES.includes(area))
  if (stranger)
    throw new Error(
      `A change names its area, \`Changes (${AREA_NAMES.join('|')}):\`. This one has ${JSON.stringify(stranger.area)}: ${stranger.what}`,
    )
  const waits = ({ todo }: Change): boolean => todo === '' || /^[^:]*:\**\s+nothing\b/i.test(todo)
  const entry = ({ what, todo }: Change): string => {
    const text = `${what.charAt(0).toUpperCase()}${what.slice(1)}${todo && `\n\n${todo}`}`
    return `- ${text.replace(/\n(?=.)/g, '\n  ')}`
  }
  const parts = Object.entries(AREAS).flatMap(([name, title]) => {
    const own = changes.filter(({ area }) => area === name)
    const sorted = [...own.filter((change) => !waits(change)), ...own.filter(waits)]
    return own.length ? [`### ${title}`, ...sorted.map(entry)] : []
  })
  return parts.length ? parts.join('\n\n') : 'Nothing changes in an app that is there already.'
}
