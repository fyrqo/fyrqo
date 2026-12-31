/**
 * Trusted Types policies by name. A `trusted-types` list in the Content-Security-Policy names the ones a page may make.
 * The browser refuses any other, and the module that makes one stops while it loads: Lit does, and the elements or the
 * island that import it never start.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { type Node, parseSync, Visitor } from 'oxc-parser'
import type { HeaderRule } from '#config/headers'
import type { BuildResult } from './build.ts'

/**
 * The names that the app's lists allow, those of every path together (a page may have a list of its own), or `undefined`
 * when any name is allowed.
 */
export function allowedPolicies(rules: readonly HeaderRule[]): string[] | undefined {
  const lists = rules
    .flatMap((rule) => Object.entries(rule.set ?? {}))
    .filter(([name]) => /^content-security-policy(?:-report-only)?$/i.test(name))
    .flatMap(([, value]) => value.split(';').map((directive) => directive.trim().split(/\s+/)))
    .filter(([name]) => name?.toLowerCase() === 'trusted-types')
    .map(([, ...names]) => names)
  if (!lists.length || lists.some((names) => names.includes('*'))) return undefined
  return [...new Set(lists.flat())].filter((name) => name !== "'none'")
}

/** `names` as the items of a list in fyrqo.config.ts. */
export const policyNames = (names: readonly string[]): string =>
  names.map((name) => (name.includes("'") ? JSON.stringify(name) : `'${name}'`)).join(', ')

/** The names a script makes policies with. One that is put together while it runs is not seen. */
const madeIn = (text: string): string[] =>
  Array.from(
    text.matchAll(/\bcreatePolicy(?:\?\.)?\(\s*(["'`])([\w#=/@.%-]+)\1/g),
    ([, , name = '']) => name,
  )

type Built = Pick<BuildResult, 'clientDir' | 'clientInputs' | 'fileHeaders' | 'head' | 'sizes'>

/** What to tell the author about policies that the browser code of a build makes and no list of the app allows. */
export function refusedPolicies(root: string, built: Built): string | undefined {
  const allowed = allowedPolicies(built.fileHeaders)
  if (!allowed) return undefined
  const read = (file: string): string[] => madeIn(readFileSync(file, 'utf8'))
  const made = built.sizes.flatMap(({ file }) => read(join(built.clientDir, file)))
  const refused = [...new Set([...madeIn(built.head), ...made])].filter((n) => !allowed.includes(n))
  if (!refused.length) return undefined
  const modules = built.clientInputs.filter((file) => /\.[cm]?[jt]sx?$/.test(file))
  const named = refused.map((name) => {
    const file = modules.find((module) => read(module).includes(name))
    const shown = file?.split('/node_modules/').at(-1)
    return `\`${name}\`${file ? ` (${shown === file ? relative(root, file) : shown})` : ''}`
  })
  return (
    `[fyrqo] Your Content-Security-Policy does not allow these Trusted Types policies: ${named.join(', ')}. ` +
    'The browser refuses them, and the elements or islands that need them do not start. ' +
    `Allow them in fyrqo.config.ts: securityHeaders({ …, csp: { 'trusted-types': [${policyNames([...allowed, ...refused])}] } })`
  )
}

/** Where a browser reads HTML from a string: a property that is set, and a method by its argument. */
const HTML_PROPERTIES = new Set(['innerHTML', 'outerHTML', 'srcdoc'])
const HTML_METHODS = new Map([
  ['insertAdjacentHTML', 1],
  ['createContextualFragment', 0],
  ['setHTMLUnsafe', 0],
  ['parseFromString', 0],
])

/**
 * The places of a module that give a string where the browser wants a `TrustedHTML`, by line. Only what is surely a
 * string counts: a call can give what a policy made.
 */
export function plainHtml(file: string, code: string): { line: number; what: string }[] {
  if (!/HTML|srcdoc|createContextualFragment|parseFromString/.test(code)) return []
  const names = new Map<string, boolean>()
  const isText = (node: Node | null | undefined): boolean => {
    switch (node?.type) {
      case 'Literal':
        return typeof node.value === 'string'
      case 'TemplateLiteral':
        return true
      case 'BinaryExpression':
        return node.operator === '+' && (isText(node.left) || isText(node.right))
      case 'ConditionalExpression':
        return isText(node.consequent) || isText(node.alternate)
      case 'Identifier':
        return names.get(node.name) === true
      default:
        return false
    }
  }
  // A name that is declared twice is a string when both are.
  const declare = (name: string, text: boolean) =>
    names.set(name, text && names.get(name) !== false)
  const { program } = parseSync(file, code, { lang: /x$/.test(file) ? 'tsx' : 'ts' })
  const parameter = (node: Node) => {
    const { type } = node
    const at = type === 'AssignmentPattern' ? node.left : node
    if (at.type !== 'Identifier') return
    declare(at.name, at.typeAnnotation?.typeAnnotation.type === 'TSStringKeyword')
  }
  new Visitor({
    VariableDeclarator({ id, init }) {
      if (id.type !== 'Identifier') return
      const typed = id.typeAnnotation?.typeAnnotation.type === 'TSStringKeyword'
      declare(id.name, typed || isText(init))
    },
    FunctionDeclaration: ({ params }) => params.forEach(parameter),
    FunctionExpression: ({ params }) => params.forEach(parameter),
    ArrowFunctionExpression: ({ params }) => params.forEach(parameter),
  }).visit(program)
  const found: { line: number; what: string }[] = []
  const add = (at: number, what: string) =>
    found.push({ line: code.slice(0, at).split('\n').length, what })
  new Visitor({
    AssignmentExpression({ left, right, start }) {
      if (left.type !== 'MemberExpression' || left.property.type !== 'Identifier') return
      const { name } = left.property
      if (HTML_PROPERTIES.has(name) && isText(right)) add(start, name)
    },
    // Written out in the JSX, it is part of the template.
    JSXAttribute({ name, value, start }) {
      if (name.name !== 'innerHTML' || value?.type !== 'JSXExpressionContainer') return
      const { expression } = value
      const fixed = expression.type === 'TemplateLiteral' && !expression.expressions.length
      if (expression.type === 'Literal' || fixed || expression.type === 'JSXEmptyExpression') return
      if (isText(expression)) add(start, 'innerHTML')
    },
    CallExpression({ callee, arguments: args, start }) {
      if (callee.type !== 'MemberExpression' || callee.property.type !== 'Identifier') return
      const { name } = callee.property
      const at = HTML_METHODS.get(name)
      if (at !== undefined && isText(args[at])) add(start, `${name}()`)
    },
  }).visit(program)
  return found
}

/** What to tell the author about strings that the browser code of the app writes as HTML, where the policy refuses them. */
export function refusedHtml(root: string, built: Built): string | undefined {
  const required = built.fileHeaders.some((rule) =>
    Object.entries(rule.set ?? {}).some(
      ([name, value]) =>
        /^content-security-policy$/i.test(name) && value.includes('require-trusted-types-for'),
    ),
  )
  if (!required) return undefined
  const own = built.clientInputs.filter(
    (file) =>
      /\.[cm]?[jt]sx?$/.test(file) &&
      !file.includes('/node_modules/') &&
      !relative(root, file).startsWith('..') &&
      // An entry that the build makes up has no file.
      existsSync(file),
  )
  const places = own.flatMap((file) =>
    plainHtml(file, readFileSync(file, 'utf8')).map(
      ({ line, what }) => `  ${relative(root, file)}:${line}: ${what}`,
    ),
  )
  if (!places.length) return undefined
  return (
    '[fyrqo] Your Content-Security-Policy asks for Trusted Types (`require-trusted-types-for`), and the browser refuses ' +
    `HTML that a script makes of a string (what the server drew stays):\n${places.join('\n')}\n  Draw it with JSX, or make it with a policy of your own ` +
    "(`trustedTypes.createPolicy('mine', { createHTML })`) that `csp: { 'trusted-types': ['fyrqo', 'mine'] }` names."
  )
}

/** Both of what the browser refuses in this build. */
export const refusals = (root: string, built: Built): (string | undefined)[] => [
  refusedPolicies(root, built),
  refusedHtml(root, built),
]
