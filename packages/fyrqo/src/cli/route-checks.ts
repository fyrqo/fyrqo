/**
 * What a route file, a channel or `src/hooks.ts` says and no server would act on: an export whose name is a letter
 * off, a rule in another shape, an endpoint that answers nothing. Read from the sources, without running them. The type
 * checker lets all of it through, and the app would go without its guard, its limit or its answer.
 */
import { readFileSync } from 'node:fs'
import { relative } from 'node:path'
import { type AnyNode, asNode, FUNCTIONS, nameOf, unwrapTs, visit, walkCode } from '#compiler'
import { rulesValue } from '#compiler/rust'
import { nearestName } from '#config'
import type { EndpointModule, ErrorModule, LayoutModule, LoadingModule, PageModule } from '#router'
import { ENDPOINT_METHODS, parseRules, RULE_KEYS, RULE_SHORTHANDS } from '#router/rules'
import type { ScanResult } from '#router/scan'
import type { Hooks } from '#server'
import { type Exported, isData, type ModuleExports, readExports } from './module-exports.ts'

/** `error`: what the file is there for does not happen. `warning`: the app can do without it. */
export interface FileIssue {
  level: 'error' | 'warning'
  /** Where (`src/routes/+page.tsx:3`), what, and what to write. */
  message: string
}

/** What a file is read as. */
export type Kind = 'page' | 'layout' | 'endpoint' | 'error' | 'loading' | 'hooks' | 'channel'
const PAGE = {
  default: true,
  rules: true,
  rateLimit: true,
  idempotent: true,
  guard: true,
  loader: true,
  action: true,
  before: true,
  after: true,
  head: true,
  prerender: true,
  revalidate: true,
  ssr: true,
  cache: true,
  search: true,
} satisfies Record<keyof PageModule, true>
const LAYOUT = {
  default: true,
  rules: true,
  guard: true,
  docs: true,
  loader: true,
  head: true,
  before: true,
  after: true,
} satisfies Record<keyof LayoutModule, true>
const ENDPOINT = {
  GET: true,
  POST: true,
  PUT: true,
  PATCH: true,
  DELETE: true,
  OPTIONS: true,
  guard: true,
  before: true,
  after: true,
  rules: true,
  rateLimit: true,
  idempotent: true,
  search: true,
  prerender: true,
  revalidate: true,
  cache: true,
  docs: true,
} satisfies Record<keyof EndpointModule, true>
const HOOKS = {
  handle: true,
  before: true,
  after: true,
  handleError: true,
  audit: true,
  securityReport: true,
  init: true,
  ready: true,
  onStart: true,
  onStop: true,
  drivers: true,
  cdn: true,
  codecs: true,
} satisfies Record<keyof Hooks, true>
/** The names each kind of file is read for: those of its type, which these lists cannot leave. */
const NAMES: Record<Kind, readonly string[]> = {
  page: Object.keys(PAGE),
  layout: Object.keys(LAYOUT),
  endpoint: Object.keys(ENDPOINT),
  error: Object.keys({ default: true, head: true } satisfies Record<keyof ErrorModule, true>),
  loading: Object.keys({ default: true } satisfies Record<keyof LoadingModule, true>),
  hooks: Object.keys(HOOKS),
  // Every other name is a function for its clients.
  channel: ['before', 'rateLimit', 'connections'],
}

/** What a hooks file is read for. */
export const HOOK_NAMES = NAMES.hooks

/** What checks who may come in. Under another name it checks nobody, so a build stops there. */
export const ACCESS: readonly string[] = ['guard', 'before', 'handle']
/** What other frameworks call it. */
const FOREIGN: Readonly<Record<string, string>> = { middleware: 'before', middlewares: 'before' }

/** The name of `names` that `name` was meant to be, if any: one letter off, or other capitals (all a short one may be). */
export const meant = (name: string, names: readonly string[]): string | undefined =>
  names.find((n) => n.toLowerCase() === name.toLowerCase()) ??
  nearestName(
    name,
    names.filter((n) => n.length > 4 && n !== 'default'),
    1,
  )

/** One file as the checks below read it. */
interface Read extends ModuleExports {
  kind: Kind
  /** `src/routes/+page.tsx`. */
  id: string
}

const isMethod = (name: string): boolean => ENDPOINT_METHODS.some((m) => m === name)

/** Whether an export is a component (`Before`, `Guard`, `Loader`): it starts with a capital and gives back markup. */
function isComponent({ name, value }: Exported): boolean {
  if (!/^[A-Z]/.test(name) || !value || !FUNCTIONS.has(value.type)) return false
  let draws = false
  const look = (node: AnyNode): undefined => {
    draws ||= node.type.startsWith('JSX') || nameOf(node) === 'children'
  }
  for (const out of returned(value)) {
    look(out)
    visit(out, look)
  }
  return draws
}

function* nameIssues({ kind, named, id }: Read): Generator<FileIssue> {
  const names = NAMES[kind]
  for (const exported of named) {
    const { name, line, value } = exported
    if (names.includes(name) || isComponent(exported)) continue
    const where = `${id}:${line} exports \`${name}\``
    if (names.includes('rules') && RULE_KEYS.some((key) => key === name)) {
      const own = `write it in \`rules\`, \`export const rules = { ${name}: … }\``
      yield { level: 'warning', message: `${where}, which does nothing in this file: ${own}.` }
      continue
    }
    const right = names.includes('before')
      ? (FOREIGN[name] ?? meant(name, names))
      : meant(name, names)
    // The function `connection` of a channel handles an event of that name.
    if (kind === 'channel' && right !== 'before' && !isData(value)) continue
    // `export const options = { … }` in an endpoint is not meant to be `OPTIONS`.
    if (right && !(isMethod(right) && isData(value)))
      yield {
        level: ACCESS.includes(right) ? 'error' : 'warning',
        message: `${where}: the name that Fyrqo reads is \`${right}\`.`,
      }
  }
}

/** What a function gives back itself, not the functions in it. */
function returned(fn: AnyNode): AnyNode[] {
  const body = asNode(fn.body)
  if (!body || body.type !== 'BlockStatement') return body ? [unwrapTs(body)] : []
  const out: AnyNode[] = []
  visit(body, (node) => {
    if (FUNCTIONS.has(node.type) || node.type.startsWith('Class')) return false
    const value = node.type === 'ReturnStatement' ? asNode(node.argument) : undefined
    if (value) out.push(unwrapTs(value))
    return undefined
  })
  return out
}

const lineOf = (source: string, node: AnyNode): number =>
  source.slice(0, node.start).split('\n').length

/** What an endpoint returns that is no answer, in words. */
const plain = (value: AnyNode): string | undefined => {
  if (value.type === 'ObjectExpression') return 'an object'
  if (value.type === 'ArrayExpression') return 'an array'
  if (value.type === 'TemplateLiteral' || typeof value.value === 'string') return 'a text'
  return undefined
}

function* endpointIssues(
  { named, open, source, id }: Read,
  writesData: boolean,
): Generator<FileIssue> {
  const methods = named.filter((e) => isMethod(e.name))
  if (methods.length === 0 && !open) {
    const message = `${id} answers no request: name a handler by its method, \`export const GET = () => json(data)\`.`
    yield { level: 'error', message }
  }
  if (writesData) return
  for (const { name, value } of methods) {
    if (!value || !FUNCTIONS.has(value.type)) continue
    for (const out of returned(value)) {
      const what = plain(out)
      if (!what) continue
      const message = `${id}:${lineOf(source, out)}: ${name} returns ${what}, which is no answer: return \`json(data)\` or a \`Response\`.`
      yield { level: 'error', message }
    }
  }
}

/** The shape of what is written out. A value that only running the module gives is checked when the app starts. */
function* shapeIssues({ kind, named, id }: Read, plugins: readonly string[]): Generator<FileIssue> {
  for (const { name, line, value } of named) {
    if (!NAMES[kind].includes(name)) continue
    const where = `${id}:${line}`
    if (name === 'guard' && isData(value) && value?.value !== null) {
      const message = `${where}: \`guard\` is one function, \`export const guard = (ctx) => …\`. A list of checks is \`before\`.`
      yield { level: 'error', message }
    }
    if (name !== 'rules' && !RULE_SHORTHANDS.some((key) => key === name)) continue
    // `prerender = { entries }`: the build asks for them.
    const given =
      value && !(name === 'prerender' && value.type === 'ObjectExpression') ? value : null
    const rules = given ? rulesValue(given) : undefined
    if (rules === undefined) continue
    try {
      parseRules(name === 'rules' ? rules : { [name]: rules }, where, plugins)
    } catch (e) {
      yield { level: 'error', message: `${e instanceof Error ? e.message : String(e)}.` }
    }
  }
}

/** Code that asks where it runs says itself what a server does. */
const ASKS =
  /\btypeof\s+(?:window|document|localStorage|sessionStorage)\b|\bin\s+globalThis\b|import\.meta\.env\.SSR/
/** What a page has and a server does not. */
const BROWSER = ['window', 'document', 'localStorage', 'sessionStorage']
/** What runs on a server for each request, by the name it is exported under. */
const RUNS = ['default', 'loader', 'action', 'guard', 'head', ...ENDPOINT_METHODS]
/** Where a request may not come to: another function, a branch, and what a component does with its children. */
const maybe = (node: AnyNode, parent: AnyNode | undefined): boolean => {
  if (FUNCTIONS.has(node.type)) return parent !== undefined
  if (/^(If|Try|Switch)Statement$|^(Conditional|Logical)Expression$/.test(node.type)) return true
  if (parent?.type !== 'JSXElement' || node.type === 'JSXOpeningElement') return false
  const tag = asNode(asNode(parent.openingElement)?.name)
  return tag?.type !== 'JSXIdentifier' || !/^[a-z]/.test(String(tag.name))
}

/** Names of the browser that a request comes to on the server: each one fails there. */
function* browserIssues({ kind, named, top, source, id }: Read): Generator<FileIssue> {
  if (ASKS.test(source)) return
  const inBrowser = named.some((e) => e.name === 'ssr')
  /** The first use of each name. */
  const uses = new Map<string, AnyNode>()
  for (const { name, value } of named) {
    if (!value || !FUNCTIONS.has(value.type)) continue
    if (!RUNS.includes(name) || (name === 'default' && inBrowser)) continue
    walkCode(value, (node, bound, parent) => {
      if (maybe(node, parent)) return false
      const used = nameOf(node)
      if (used && BROWSER.includes(used) && !bound.has(used) && !top.has(used) && !uses.has(used))
        uses.set(used, node)
      return undefined
    })
  }
  const page = kind === 'page' ? ', or export `ssr = false`' : ''
  for (const [used, node] of uses) {
    const message = `${id}:${lineOf(source, node)} reads \`${used}\`, which a server does not have: read it in \`onMount\` or an event handler${page}.`
    yield { level: 'warning', message }
  }
}

/** What a dev server found out about a file, as long as the file stays the same. */
const checked = new Map<string, { source: string; key: string; issues: FileIssue[] }>()

function issuesOf(
  file: string,
  kind: Kind,
  root: string,
  plugins: readonly string[],
  writesData: boolean,
): FileIssue[] {
  const id = relative(root, file).split('\\').join('/')
  const key = [id, kind, writesData, ...plugins].join(' ')
  const before = checked.get(file)
  if (before?.key === key && before.source === readFileSync(file, 'utf8')) return before.issues
  const read: Read = { ...readExports(file), kind, id }
  const issues = [
    ...nameIssues(read),
    ...(kind === 'endpoint' ? endpointIssues(read, writesData) : []),
    ...shapeIssues(read, plugins),
    ...browserIssues(read),
  ]
  checked.set(file, { source: read.source, key, issues })
  return issues
}

/** The route files of an app, each with its kind. */
export function routeFiles(scan: ScanResult): Map<string, Kind> {
  const files = new Map<string, Kind>()
  for (const route of scan.routes) {
    if (route.page) files.set(route.page, 'page')
    if (route.endpoint) files.set(route.endpoint, 'endpoint')
    for (const layout of route.ruleLayouts ?? route.layouts) files.set(layout, 'layout')
  }
  for (const { error, notFound } of [...scan.routes, ...scan.fallbacks])
    for (const boundary of [error, notFound]) if (boundary) files.set(boundary.file, 'error')
  for (const { file } of scan.loading) files.set(file, 'loading')
  return files
}

/**
 * What is wrong with `files`, sorted by file. `plugins`: the names of the listed plugins, each a key of `rules`.
 * `writesData`: whether an endpoint may return data, which the `codecs` of `src/hooks.ts` write.
 */
export const moduleIssues = (
  files: ReadonlyMap<string, Kind>,
  root: string,
  plugins: readonly string[] = [],
  writesData = false,
): FileIssue[] =>
  [...files]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .flatMap(([file, kind]) => issuesOf(file, kind, root, plugins, writesData))
