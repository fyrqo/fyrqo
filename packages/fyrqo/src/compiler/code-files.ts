import { readFileSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { dirname } from 'node:path'
import { parseSync } from 'oxc-parser'
import { type AnyNode, asNode, asNodes } from './ast.ts'
import { ENV, type ModulePart, moduleParts } from './module-parts.ts'
import { nameOf } from './routes.ts'

/** A module of the app, read for what its code does (`./effects.ts`). */
export interface CodeFile {
  /** Its path. */
  id: string
  parts: readonly ModulePart[]
  /** Where an import of this file leads to: a module of the app, or the name of what is not read. */
  open(path: string): CodeFile | string
}

/** The package a file of `node_modules` belongs to: the last one in its path. */
const PACKAGE = /.*[\\/]node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)/
const SCRIPT = /\.[cm]?[jt]sx?$/

/** The app's modules of one build, each read once and only when it is asked for. */
export class CodeFiles {
  readonly names = new CodeNames()
  /** Whether a module was asked for. */
  asked = false
  private readonly files = new Map<string, CodeFile>()

  /** The module that `path`, written in the file `from`, leads to. A package is its name: its code is not read. */
  open(path: string, from: string): CodeFile | string {
    // Each entry of Fyrqo (`fyrqo/i18n`) has its own state.
    if (/^fyrqo(\/|$)/.test(path)) return path
    let file: string
    try {
      file = Bun.resolveSync(path, dirname(from))
    } catch {
      // The bundler reports an import that leads nowhere.
      return path
    }
    return PACKAGE.exec(file)?.[1] ?? (SCRIPT.test(file) ? this.read(file) : file)
  }

  /** The module in `file`. */
  read(file: string): CodeFile {
    this.asked = true
    const known = this.files.get(file)
    if (known) return known
    const { program } = parseSync(file, readFileSync(file, 'utf8'))
    const read = this.file(file, moduleParts(program))
    this.files.set(file, read)
    return read
  }

  /** A module that is parsed already. */
  file(id: string, parts: readonly ModulePart[]): CodeFile {
    return { id, parts, open: (path) => this.open(path, id) }
  }
}

/** What a name leads to. */
export interface Site {
  /** What it is called everywhere: `file` and `name`, a package, or the name itself when nothing declares it. */
  key: string
  name: string
  /** What declares it, and the file that is in. A file without a part: all it exports (`import * as`). */
  file?: CodeFile
  part?: ModulePart
  /** Set for what is not read: the package, or the path. */
  pack?: string
}

/** Whether calls can set something in a package that its other functions read. Not `fyrqo` itself, nor `node:fs`. */
export const hasState = (pack: string): boolean => pack !== 'fyrqo' && !isBuiltin(pack)

/** A name as it is written in an import, an export or an object: `a`, `'a-b'`, `#a`. */
export function written(node: unknown): string | undefined {
  const n = asNode(node)
  if (n?.type === 'PrivateIdentifier') return `#${String(n.name)}`
  return n?.type === 'Literal' ? String(n.value) : nameOf(n)
}

/** Follows the names of modules through imports and exports to what declares them. */
export class CodeNames {
  private readonly files = new WeakMap<CodeFile, Map<string, Site>>()
  /** The exports being looked up: files may export all of each other. */
  private readonly asked = new Set<string>()

  /** Where `name` of a file leads to. */
  site(file: CodeFile, name: string): Site {
    const sites = this.files.get(file) ?? new Map<string, Site>()
    this.files.set(file, sites)
    // The first time all of them: a file is looked up by name often.
    if (sites.size === 0)
      for (const part of file.parts) {
        const names = part.node.type === 'ExportDefaultDeclaration' ? ['default'] : part.names
        for (const n of names) sites.set(n, { key: `${file.id}\0${n}`, name: n, file, part })
      }
    const site = sites.get(name) ?? { key: name, name }
    if (site.part?.kind !== 'import') return site
    const { node, statement } = site.part
    const asked = node.type === 'ImportNamespaceSpecifier' ? '*' : written(node.imported)
    const found = this.from(file, statement, asked ?? 'default')
    sites.set(name, found)
    return found
  }

  private from(file: CodeFile, statement: AnyNode, name: string): Site {
    return this.exported(file.open(String(asNode(statement.source)?.value)), name)
  }

  /** The export `name` of a module, `*` for all of them. */
  exported(file: CodeFile | string, name: string): Site {
    if (typeof file === 'string')
      return name === 'env' && /^(node:process|process|bun)$/.test(file)
        ? { key: ENV, name }
        : { key: `\0${file}${hasState(file) ? '' : `\0${name}`}`, name, pack: file }
    const key = `${file.id}\0${name}`
    if (name === '*') return { key, name, file }
    if (this.asked.has(key)) return { key, name }
    this.asked.add(key)
    const found = this.found(file, name)
    this.asked.delete(key)
    return found ?? { key, name }
  }

  private found(file: CodeFile, name: string): Site | undefined {
    for (const { statement, names } of file.parts) {
      if (statement.type === 'ExportDefaultDeclaration' && name === 'default')
        return this.site(file, names[0] ?? name)
      if (statement.type !== 'ExportNamedDeclaration') continue
      if (names.includes(name)) return this.site(file, name)
      const listed = asNodes(statement.specifiers).find((s) => written(s.exported) === name)
      const local = listed && (written(listed.local) ?? name)
      if (local)
        return asNode(statement.source) ? this.from(file, statement, local) : this.site(file, local)
    }
    for (const { statement } of file.parts) {
      if (statement.type !== 'ExportAllDeclaration') continue
      const all = written(statement.exported)
      if (all === name) return this.from(file, statement, '*')
      const site = all === undefined ? this.from(file, statement, name) : undefined
      if (site?.part || site?.pack) return site
    }
    return undefined
  }

  /** The things that code of `file` using `name` leads to: that one, and in other files all that its code uses in turn. */
  behind(file: CodeFile, name: string): ReadonlySet<string> {
    const out = new Set<string>()
    const follow = (from: CodeFile, use: string): void => {
      const { key, file: next, part } = this.site(from, use)
      if (out.has(key)) return
      out.add(key)
      if (next && next !== file)
        for (const { uses } of part ? [part] : next.parts)
          for (const more of uses) follow(next, more)
    }
    follow(file, name)
    return thingsOf(file, out)
  }
}

/** Things as `file` names them: its own by their name alone. */
export function thingsOf(file: CodeFile, keys: Iterable<string>): ReadonlySet<string> {
  const own = `${file.id}\0`
  return new Set([...keys].map((key) => (key.startsWith(own) ? key.slice(own.length) : key)))
}
