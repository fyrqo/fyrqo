import { type Program, parseSync } from 'oxc-parser'
import type { LayoutModule, PageModule } from '#router'
import { type AnyNode, asNode, asNodes } from './ast.ts'
import { CodeFiles, written } from './code-files.ts'
import { SourceEdits } from './edits.ts'
import { Effects, EVERYWHERE, IMPORTED } from './effects.ts'
import { findIslands } from './islands.ts'
import {
  acts,
  ENV,
  type ModulePart,
  moduleParts,
  neededParts,
  type Reason,
} from './module-parts.ts'
import { nameOf } from './routes.ts'
import { BROWSER_NAMES, dropServerBranches } from './server-branches.ts'

/** What Fyrqo reads from a page or a layout file. */
export type RouteExport = keyof PageModule | keyof LayoutModule

/**
 * Where each of those exports runs. The type names every key of both modules, so an option added to a page or a
 * layout does not compile before it is listed here. `default`, the component, is in the browser as an island only.
 */
export const ROUTE_EXPORTS = {
  default: 'browser',
  loader: 'server',
  action: 'server',
  head: 'server',
  prerender: 'server',
  revalidate: 'server',
  cache: 'server',
  ssr: 'server',
  // Parsed on the server, which hands the page `props.search`: the schema builder never ships.
  search: 'server',
  guard: 'server',
  before: 'server',
  after: 'server',
  rules: 'server',
  rateLimit: 'server',
  idempotent: 'server',
  // Read by the build, for the API reference page.
  docs: 'server',
} satisfies Record<RouteExport, 'server' | 'browser'>

/** The exports of a route module that only ever run on the server. */
export const SERVER_EXPORTS: ReadonlySet<string> = new Set([
  ...Object.entries(ROUTE_EXPORTS).flatMap(([name, runs]) => (runs === 'server' ? [name] : [])),
  // The older name of `prerender.entries`.
  'entries',
])

const BROWSER_OF_GLOBAL = new RegExp(
  `\\b(?:globalThis|self)\\??\\.(?:${BROWSER_NAMES.join('|')})\\b`,
)

/** Whether a part binds a name of `fyrqo/navigation` that is for the browser: `afterNavigate`, `import * as nav`. */
const navigates = ({ kind, node, statement }: ModulePart): boolean =>
  kind === 'import' &&
  asNode(statement.source)?.value === 'fyrqo/navigation' &&
  nameOf(node.imported) !== 'href'

/** Whether code at the top level is written for the browser: it uses what only a browser has, or asks for it. */
function forBrowser(p: ModulePart, parts: readonly ModulePart[], source: string): boolean {
  const named = [...p.uses].some((n) => {
    const own = parts.find((other) => other.names.includes(n))
    return own ? navigates(own) : BROWSER_NAMES.includes(n)
  })
  return named || BROWSER_OF_GLOBAL.test(source.slice(p.node.start, p.node.end))
}

/** Why the browser build cannot have a server export that it needs, and what to do about it. */
function refusal(server: ModulePart, needed: ReadonlyMap<ModulePart, Reason>, line: Line): string {
  const name = server.names[0]
  const why = needed.get(server)
  const away = 'which runs on the server and is not in the browser build'
  if (why?.changes)
    return `${line(server)}: \`${name}\` changes \`${why.name}\`, which the browser build uses too, and \`${name}\` is not in it. Make that change in a statement of its own.`
  let user = why?.by
  // What a statement needs is there because of the statement, not of an island.
  for (let p = user; p; p = needed.get(p)?.by) if (needed.get(p)?.changes) user = p
  return user && needed.get(user)?.changes
    ? `${line(user)}: this runs in the browser too and uses \`${name}\`, ${away}. Put what both need in a constant of its own. If it is for the server only, write \`if (typeof window === 'undefined') { … }\` around it.`
    : `${line(server)}: an island uses \`${name}\`, ${away}. Put what both need in a constant of its own, or pass it to the island as a prop.`
}
type Line = (part: ModulePart) => string

export interface StripOptions {
  /** The exports left out. Default: those that run on the server only. */
  omitted?: ReadonlySet<string>
  /** The file's islands, by name. */
  islands?: readonly string[]
  /** Keep the islands and what they need, nothing else: for a file no other browser module imports. */
  only?: boolean
  /** Keep the line numbers, for the dev server's error stacks. */
  live?: boolean
  /** The file, for messages. */
  file?: string
  /** The app's modules, to see what a call of one of their functions does. */
  files?: CodeFiles
}

/** What the browser gets of a route file: no branch that only a server takes, no server export, nothing only they use. */
export function browserPart(
  input: string,
  program: Program,
  file: string,
  options: { page?: boolean; islandsOnly?: boolean; live?: boolean; files?: CodeFiles } = {},
): string {
  const { page = false, islandsOnly: only = false, live = false, files } = options
  const source = dropServerBranches(input, program)
  const parsed = source === input ? program : parseSync(file, source).program
  const islands = findIslands(parsed, source, { clientPage: page, file }).sites.map((i) => i.name)
  return stripServerExports(source, parsed, { islands, only, live, file, ...(files && { files }) })
}

/**
 * For the client build of a route module (`+page.tsx`, `+layout.tsx`...): removes the server-only exports
 * (`loader`, `before`, `head`...) and then everything only they used: top-level helpers, and imports such as a
 * database client. With `only`, the rest that no island needs goes too: the page's own markup, its other exports,
 * its comments. Islands defined in the same file keep working, and no server code (or secret) reaches the browser.
 * The branches that only a server takes are gone by then (`./server-branches.ts`).
 */
export function stripServerExports(
  source: string,
  program: Program,
  options: StripOptions = {},
): string {
  const { omitted = SERVER_EXPORTS, islands = [], only = false, live = false } = options
  const parts = moduleParts(program)
  const left = (p: ModulePart): boolean =>
    p.statement.type === 'ExportNamedDeclaration' &&
    p.names.length > 0 &&
    p.names.every((n) => omitted.has(n))
  /** The specifiers of an export list that stay. */
  const listed = (statement: AnyNode): AnyNode[] =>
    asNodes(statement.specifiers).filter((x) => {
      const name = written(x.exported)
      return !name || !omitted.has(name)
    })
  const { file = 'module', files = new CodeFiles() } = options
  const page = files.file(file, parts)
  const effects = new Effects(files.names)
  /** Whether a part changes something of another file. Only then does it matter what the islands use of those. */
  let outside = false
  // Who takes a value: other code of the file, Fyrqo as an option or the component. A list only names it.
  const taken = new Set(
    parts.flatMap(({ statement, names, uses }) => {
      if (statement.type !== 'ExportNamedDeclaration' || asNode(statement.declaration))
        return [...uses].filter((n) => !names.includes(n))
      const stay = listed(statement)
      return asNodes(statement.specifiers).flatMap((x) =>
        stay.includes(x) && written(x.exported) !== 'default' ? [] : [written(x.local) ?? ''],
      )
    }),
  )
  /** What brings a part along that no island names: something it changes, or a browser it is written for. */
  const brings = (p: ModulePart): Iterable<string> => {
    // A directive (`'use island'`) says which components are islands.
    if (p.node.directive) return [EVERYWHERE]
    // A statement, and a declaration whose value nobody takes, is there for what it does.
    const unused = p.node.type === 'VariableDeclarator' && !p.names.some((n) => taken.has(n))
    const free = (p.kind === 'statement' || (unused && !left(p))) && acts(p.node)
    if (free && forBrowser(p, parts, source)) return [EVERYWHERE]
    const changed = effects.changedBy(page, p, free ? 'likely' : 'certain', free)
    outside ||= [...changed].some((thing) => thing.includes('\0') || thing.startsWith(ENV))
    return changed
  }
  const own = only
    ? neededParts(parts, [EVERYWHERE, IMPORTED, ...islands], brings, (name) =>
        outside ? files.names.behind(page, name) : [name],
      )
    : neededParts(parts, islands)
  const server = [...own.keys()].find(left)
  const line: Line = ({ node }) => `${file}:${source.slice(0, node.start).split('\n').length}`
  if (server) throw new Error(refusal(server, own, line))
  const kept = only ? own : restOf(parts, left, listed)
  return kept ? cutTo(kept, source, program, parts, listed, { only, live, file }) : source
}

/** The source of a module without the parts that are not `kept`. `listed`: what stays of an export list. */
function cutTo(
  kept: Pick<ReadonlySet<ModulePart>, 'has'>,
  source: string,
  program: Program,
  parts: readonly ModulePart[],
  listed: (statement: AnyNode) => AnyNode[],
  { only, live, file }: { only: boolean; live: boolean; file: string },
): string {
  const s = new SourceEdits(source)
  const drop = (start: number, end: number, between = ''): void => {
    const text = live ? source.slice(start, end).replace(/[^\n]/g, '') : between
    if (start < end && text) s.overwrite(start, end, text)
    else s.remove(start, end)
  }
  // What the comments for the translation say about a statement (`@i18n-ignore`) or the file: that runs after this.
  const notes = source.includes('@i18n')
    ? parseSync(file, source, { lang: 'tsx' }).comments.flatMap(({ value, start, end }) =>
        value.trim().startsWith('@i18n') ? [{ value: value.trim(), start, end }] : [],
      )
    : []
  /** Drops code, but not what a comment in it says about the file, or from `about` on about what comes after. */
  const dropCode = (from: number, to: number, about = to): void => {
    let start = from
    for (const note of notes) {
      if (note.start < from || note.end > to) continue
      if (note.start < about && note.value !== '@i18n-ignore-file') continue
      drop(start, note.start, '\n')
      start = note.end
    }
    drop(start, to, only || start > from ? '\n' : '')
  }
  /** Takes the items that go out of a comma list. */
  const thin = (items: readonly AnyNode[], stays: (item: AnyNode) => boolean): void => {
    let end: number | undefined
    let from: number | undefined
    for (const item of items) {
      if (!stays(item)) {
        from ??= item.start
        continue
      }
      if (from !== undefined) drop(from, item.start)
      from = undefined
      end = item.end
    }
    const last = items.at(-1)
    if (from !== undefined && last) drop(end ?? from, last.end)
  }
  let at = 0
  let before = 0
  for (const statement of asNodes(program.body)) {
    const last = before
    before = statement.end
    const mine = parts.filter((p) => p.statement === statement)
    const effect =
      statement.type === 'ImportDeclaration' && asNodes(statement.specifiers).length === 0
    // Outside `only`, what has no part (a type, an import for its effect) stays as it is.
    if (!(mine.some((p) => kept.has(p)) || effect || (!only && mine.length === 0))) {
      // With the comments right before it, which would be about the next statement now.
      const first = notes.find((c) => c.start >= last && c.end <= statement.start)
      if (!only) dropCode(first?.start ?? statement.start, statement.end)
      continue
    }
    if (only) dropCode(at, statement.start, last)
    at = statement.end
    const list = mine.filter((p) => p.node.type === 'VariableDeclarator')
    thin(
      list.map((p) => p.node),
      (node) => list.some((p) => p.node === node && kept.has(p)),
    )
    if (statement.type === 'ExportNamedDeclaration' && !statement.declaration) {
      const stay = listed(statement)
      thin(asNodes(statement.specifiers), (x) => stay.includes(x))
    }
  }
  if (only) dropCode(at, source.length)
  return s.toString()
}

/** What stays when only the `left` exports and what they alone use go; `undefined` when the file has none of them. */
function restOf(
  parts: readonly ModulePart[],
  left: (p: ModulePart) => boolean,
  listed: (statement: AnyNode) => AnyNode[],
): Set<ModulePart> | undefined {
  const stay = new Set<ModulePart>()
  const used = new Set<string>()
  let changed = false
  for (const p of parts) {
    if (left(p)) {
      changed = true
      continue
    }
    const exported = p.statement.type.startsWith('Export')
    if (!exported && p.kind !== 'statement') continue
    const list = p.kind === 'export' && p.statement.type === 'ExportNamedDeclaration'
    const names = list ? listed(p.statement) : []
    if (list && names.length < asNodes(p.statement.specifiers).length) changed = true
    if (list && names.length === 0) continue
    stay.add(p)
    // `export { a } from './x'` uses nothing of this file.
    const own = p.statement.source ? [] : names.map((x) => nameOf(x.local) ?? '')
    for (const n of list ? own : p.uses) used.add(n)
  }
  if (!changed) return undefined
  for (const p of neededParts(parts, used).keys()) if (!left(p)) stay.add(p)
  return stay
}
