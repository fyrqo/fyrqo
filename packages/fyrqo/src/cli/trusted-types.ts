/**
 * Trusted Types policies by name. A `trusted-types` list in the Content-Security-Policy names the ones a page may make.
 * The browser refuses any other, and the module that makes one stops while it loads: Lit does, and the elements or the
 * island that import it never start.
 */
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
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
