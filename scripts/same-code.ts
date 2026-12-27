/**
 * Whether the scripts of two builds are the same code, for `scripts/compare-answers.ts`. A minifier gives out its short
 * names by how often each is used in the whole app, so a constant that is gone from one place renames variables in all
 * others. Here a variable is told by its declaration (which scope, which place in it) and an import by what the other
 * file exports, so other letters are no difference, and two arguments that changed places are one.
 */
import { parseSync } from 'oxc-parser'
import { type AnyNode, anyNode, asNode, asNodes } from '../packages/fyrqo/src/compiler/ast.ts'
import { nameOf, scopeNames } from '../packages/fyrqo/src/compiler/routes.ts'

export interface Script {
  /** `/assets/c-1a2b3c4d.js`, which the other files import it by. */
  address: string
  text: string
}

interface Import {
  from: string
  name: string
}

/** The bundler's own files, whose exports it names. Every other name is one that somebody may ask for. */
const SHARED = /\/c-[^/]+$/
/** What says where a node stands or how it was written, not what it is. */
const WRITTEN = new Set(['type', 'start', 'end', 'range', 'raw', 'shorthand', 'parent'])
/** The part of a node that is a name in itself, not a variable. */
const NAMES: Record<string, string> = {
  MemberExpression: 'property',
  Property: 'key',
  MethodDefinition: 'key',
  PropertyDefinition: 'key',
  LabeledStatement: 'label',
  BreakStatement: 'label',
  ContinueStatement: 'label',
}

const text = (v: unknown): string => nameOf(v) ?? String(asNode(v)?.value)

class Side {
  private readonly files = new Map<string, { index: number; program: AnyNode; names: string[] }>()
  private readonly imports = new Map<string, Map<string, Import>>()
  private readonly exports = new Map<string, Map<string, string>>()
  /** What is no JavaScript is compared as it stands. */
  private readonly unread = new Map<string, string>()

  constructor(scripts: (Script | undefined)[]) {
    for (const [index, script] of scripts.entries()) {
      if (!script) continue
      const { program: parsed, errors } = parseSync('built.js', script.text)
      if (errors.length) {
        this.unread.set(script.address, script.text)
        continue
      }
      const program = anyNode(parsed)
      const names = scopeNames({ ...program, type: 'BlockStatement' })
      this.files.set(script.address, { index, program, names })
      this.links(script.address, program)
    }
  }

  /** A file's code with each variable told by its declaration. */
  code(address: string): string {
    const file = this.files.get(address)
    return file ? this.write(file.program, [file.names], address) : (this.unread.get(address) ?? '')
  }

  private links(address: string, program: AnyNode): void {
    const imports = new Map<string, Import>()
    const exports = new Map<string, string>()
    for (const statement of asNodes(program.body))
      for (const s of asNodes(statement.specifiers)) {
        const from = this.source(statement.source, address)
        if (s.type === 'ImportSpecifier')
          imports.set(text(s.local), { from, name: text(s.imported) })
        else if (s.type === 'ImportDefaultSpecifier')
          imports.set(text(s.local), { from, name: 'default' })
        else if (s.type === 'ImportNamespaceSpecifier')
          imports.set(text(s.local), { from, name: '*' })
        else if (s.type === 'ExportSpecifier') {
          // `export { a as b } from './other.js'` is an import that no variable here can have the name of.
          const local = statement.source ? `${from} ${text(s.local)}` : text(s.local)
          if (statement.source) imports.set(local, { from, name: text(s.local) })
          exports.set(text(s.exported), local)
        }
      }
    this.imports.set(address, imports)
    this.exports.set(address, exports)
  }

  private source(node: unknown, address: string): string {
    const value = asNode(node)?.value
    if (typeof value !== 'string') return ''
    return /^\.{0,2}\//.test(value) ? new URL(value, `http://app${address}`).pathname : value
  }

  /** What a file's export is, wherever it was declared. */
  private exported({ from, name }: Import, seen: string[] = []): string {
    const file = this.files.get(from)
    const local = this.exports.get(from)?.get(name)
    const at = `${from} ${name}`
    if (!file || local === undefined || seen.includes(at))
      return `${file ? `file ${file.index}${this.offered(from)}` : from} ${name}`
    const next = this.imports.get(from)?.get(local)
    if (next) return this.exported(next, [...seen, at])
    return `file ${file.index} ${this.variable(local, [file.names], from)}`
  }

  /** All that a file exports, by name: for code that takes the file as a whole. */
  private offered(address: string): string {
    const names = this.files.get(address)?.names ?? []
    const all = [...(this.exports.get(address) ?? [])]
    return JSON.stringify(all.map(([n, l]) => `${n} ${this.local(l, names, address)}`).sort())
  }

  private local(name: string, names: string[], address: string): string {
    const from = this.imports.get(address)?.get(name)
    return from ? `${from.from} ${from.name}` : this.variable(name, [names], address)
  }

  private variable(name: string, scopes: string[][], address: string): string {
    const depth = scopes.map((names) => names.includes(name)).lastIndexOf(true)
    if (depth >= 0) return `@${depth}.${scopes[depth]?.indexOf(name)}`
    const from = this.imports.get(address)?.get(name)
    return from ? `<${this.exported(from)}>` : `!${name}`
  }

  private write(node: AnyNode, outer: string[][], address: string): string {
    const own = scopeNames(node)
    const scopes = own.length ? [...outer, own] : outer
    const name = nameOf(node)
    if (name !== undefined) return this.variable(name, scopes, address)
    const from = 'source' in node ? this.source(node.source, address) : ''
    const file = this.files.get(from)
    if (node.type === 'ImportDeclaration') return `import ${file?.index ?? from}`
    if (node.type === 'ExportNamedDeclaration' && !node.declaration) return this.offers(address)
    // `import('./c-1a2b3c4d.js')` gives an object with the names of the file's exports.
    const whole = file ? `${file.index}${this.offered(from)}` : ''
    // The name of a function's or a class's declaration is one of the scope around it.
    const around = node.type.endsWith('Declaration') ? outer : scopes
    const parts = Object.keys(node)
      .filter((key) => !WRITTEN.has(key))
      .map((key) => `${key}:${this.part(node, key, key === 'id' ? around : scopes, address)}`)
    return `${node.type}(${whole}${parts.join()})`
  }

  /** What `export { … }` says: which variables, and under which names when these are not the bundler's own. */
  private offers(address: string): string {
    const names = this.files.get(address)?.names ?? []
    const all = [...(this.exports.get(address) ?? [])].map(([exported, local]) =>
      [SHARED.test(address) ? '' : exported, this.variable(local, [names], address)].join(' '),
    )
    return `export ${all.sort().join()}`
  }

  private part(node: AnyNode, key: string, scopes: string[][], address: string): string {
    const value = node[key]
    if (NAMES[node.type] === key && !node.computed && nameOf(value)) return text(value)
    if (node.type === 'MetaProperty') return text(value)
    const one = (v: unknown): string => {
      const child = asNode(v)
      if (child) return this.write(child, scopes, address)
      if (Array.isArray(v)) return `[${v.map(one).join()}]`
      return v instanceof RegExp || typeof v === 'bigint' ? String(v) : (JSON.stringify(v) ?? '')
    }
    return one(value)
  }
}

/** Of pairs of scripts (all of an app's), those that are the same code. `plain` takes out what each build writes anew. */
export function sameCode<T extends { old: Script | undefined; now: Script | undefined }>(
  pairs: T[],
  plain: { old: (text: string) => string; now: (text: string) => string },
): Set<T> {
  const old = new Side(pairs.map((pair) => pair.old))
  const now = new Side(pairs.map((pair) => pair.now))
  return new Set(
    pairs.filter(
      (pair) =>
        pair.old &&
        pair.now &&
        plain.old(old.code(pair.old.address)) === plain.now(now.code(pair.now.address)),
    ),
  )
}
