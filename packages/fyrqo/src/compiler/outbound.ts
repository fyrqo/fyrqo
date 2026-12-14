/**
 * `fetch` in the app's server code is the framework's bounded one (RFC 0025, `server.fetch`): the server build
 * gives each app module that calls the global `fetch` an import of it, so the same limits hold as on the Rust
 * runtime. The global itself is left as it is, for packages and for the framework's own calls.
 */
import { type BindingPattern, type Directive, parseSync, type Statement } from 'oxc-parser'

/** Where the bounded `fetch` lives: resolved to `#server/outbound`, like the SSR runtime's import. */
export const OUTBOUND_MODULE = '@fyrqo/server/outbound'

/** Appended, not prepended: imports are hoisted, and the module's line numbers stay as they are. */
export const OUTBOUND_IMPORT = `\nimport { fetch } from '${OUTBOUND_MODULE}'\n`

/** `fetch` as a name of its own: not `x.fetch`, nor part of a longer name. */
const NAMES_FETCH = /(?<![\w$.])fetch(?![\w$])/

/** The names a binding pattern declares. */
function patternNames(p: BindingPattern | null, out: string[]): void {
  if (!p) return
  if (p.type === 'Identifier') out.push(p.name)
  else if (p.type === 'AssignmentPattern') patternNames(p.left, out)
  else if (p.type === 'ObjectPattern')
    for (const prop of p.properties)
      patternNames(prop.type === 'RestElement' ? prop.argument : prop.value, out)
  else for (const el of p.elements) patternNames(el?.type === 'RestElement' ? el.argument : el, out)
}

/** The names one top-level statement declares (imports, variables, functions, classes). */
function declared(s: Directive | Statement, out: string[]): void {
  if (s.type === 'ExportNamedDeclaration') {
    if (s.declaration) declared(s.declaration, out)
  } else if (s.type === 'ImportDeclaration')
    for (const spec of s.specifiers) out.push(spec.local.name)
  else if (s.type === 'VariableDeclaration') for (const d of s.declarations) patternNames(d.id, out)
  else if (s.type === 'FunctionDeclaration' || s.type === 'ClassDeclaration') {
    if (s.id) out.push(s.id.name)
  } else if (s.type === 'TSImportEqualsDeclaration') out.push(s.id.name)
}

/**
 * Whether a module calls the global `fetch`: it names `fetch`, and declares no `fetch` of its own at its top level
 * (an import of another `fetch`, a variable, a function). A `fetch` declared inside a function shadows the import,
 * as any name does.
 */
export function readsGlobalFetch(file: string, source: string): boolean {
  if (!NAMES_FETCH.test(source)) return false
  const jsx = /x$/.test(file)
  const lang = /\.[cm]?jsx?$/.test(file) ? (jsx ? 'jsx' : 'js') : jsx ? 'tsx' : 'ts'
  const names: string[] = []
  for (const s of parseSync(file, source, { lang }).program.body) declared(s, names)
  return !names.includes('fetch')
}
