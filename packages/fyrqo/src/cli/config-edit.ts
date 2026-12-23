import { parseSync } from 'oxc-parser'
import { isPerStage } from '#config'
import {
  child,
  children,
  configObject,
  isNode,
  type Node,
  nameOf,
  topLevel,
  unwrap,
} from './config-ast.ts'
import { policyNames } from './trusted-types.ts'

const keyOf = (p: Node) => nameOf(p.key) ?? child(p, 'key')?.value

function property(object: Node, key: string) {
  if (object.type !== 'ObjectExpression') throw new Error(`Use an object literal to add ${key}`)
  const fields = children(object, 'properties')
  if (fields.some((p) => p.computed || p.type !== 'Property'))
    throw new Error(`Cannot safely add ${key} to a config with a spread or computed key`)
  const matches = fields.filter((p) => keyOf(p) === key)
  if (matches.length > 1 || matches[0]?.method || (matches[0] && matches[0].kind !== 'init'))
    throw new Error('Use a single value for ' + key)
  const field = matches[0]
  return field ? unwrap(child(field, 'value')) : undefined
}

/** Whether `item` calls `local`: `name(…)` or `ns.name(…)`. */
function calls(item: Node, local: string): boolean {
  const callee = child(item, 'callee')
  return callee?.type === 'MemberExpression' && !callee.computed
    ? `${nameOf(callee.object)}.${nameOf(callee.property)}` === local
    : nameOf(callee) === local
}

function inspect(text: string) {
  const { program, errors } = parseSync('config.ts', text)
  const statements = isNode(program) ? children(program, 'body') : []
  const object = configObject(statements)
  if (errors.length || !object)
    throw new Error('Use a default export with a literal config object to edit it automatically')
  return { object, statements }
}

/** Insert at syntax nodes only. Retain original comments, indentation and line endings. */
export class ConfigEdit {
  readonly changes: string[] = []
  /** What else changes for whoever runs the command. */
  readonly notes: string[] = []
  constructor(
    public text: string,
    private readonly service?: string,
  ) {}

  private object() {
    const root = inspect(this.text).object
    if (!this.service) return root
    const named = property(root, 'services')
    const own = named && property(named, this.service)
    if (!own) throw new Error(`Missing services.${this.service} in the config`)
    return own
  }

  private insert(at: number, value: string) {
    const lineEnd = this.text.includes('\r\n') ? '\r\n' : '\n'
    this.text = this.text.slice(0, at) + value.replaceAll('\n', lineEnd) + this.text.slice(at)
    inspect(this.text)
    this.changes.push(value.replace(/^,/, '').trim())
  }

  private prepend(node: Node, entry: string) {
    const rest = this.text.slice(node.start + 1, node.end - 1)
    const indentation = /^[\t ]*\r?\n([ \t]*)/.exec(rest)?.[1]
    if (indentation !== undefined) {
      const pad = rest.trim() ? indentation : indentation + '  '
      this.insert(node.start + 1, `\n${pad}${entry},`)
    } else {
      const space = rest.startsWith(' ') ? ' ' : ''
      this.insert(node.start + 1, space + entry + (rest.trim() ? (space ? ',' : ', ') : ''))
    }
  }

  // Plugin execution and shared-port service routing both depend on declaration order.
  private append(node: Node, items: Node[], entry: string) {
    const last = items.at(-1)
    if (!last) return this.prepend(node, entry)
    const tail = this.text.slice(last.end, node.end - 1)
    const gap = tail.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').trim()
    if (gap && gap !== ',') throw new Error('Expected a comma after the last entry')
    const pad = /\n([ \t]*)$/.exec(tail)
    if (pad) {
      const start = this.text.lastIndexOf('\n', last.start) + 1
      const indent = /^[ \t]*/.exec(this.text.slice(start, last.start))?.[0] ?? ''
      const at = node.end - 1 - (pad[1]?.length ?? 0)
      if (!gap) this.text = this.text.slice(0, last.end) + ',' + this.text.slice(last.end)
      this.insert(at + (gap ? 0 : 1), `${indent}${entry},\n`)
    } else this.insert(last.end, ', ' + entry)
  }

  /** Append only to an explicit language list, or override an inherited one on this named app. */
  locale(code: string, inherited: readonly string[]): boolean {
    const section = property(this.object(), 'i18n')
    const list = section && property(section, 'locales')
    if (!list) {
      if (!this.service) return false
      this.add('locales', JSON.stringify([...inherited, code]), 'i18n')
      return true
    }
    if (list.type !== 'ArrayExpression') return false
    const items = children(list, 'elements')
    if (!items.every((n) => n.type === 'Literal' && typeof n.value === 'string')) return false
    if (items.some((n) => n.value === code)) return false
    const first = items[0]
    const entry = first && this.text[first.start] === "'" ? `'${code}'` : JSON.stringify(code)
    this.append(list, items, entry)
    return true
  }

  has(name: string) {
    return !!property(this.object(), name)
  }

  add(name: string, value: string, section?: string) {
    const root = this.object()
    const object = section ? property(root, section) : root
    const key = /^[a-zA-Z_$][\w$]*$/.test(name) ? name : JSON.stringify(name)
    const entry = `${key}: ${value}`
    if (!object) {
      this.prepend(root, `${section}: { ${entry} }`)
      return
    }
    const existing = property(object, name)
    if (existing) {
      if (this.text.slice(existing.start, existing.end) === value) return
      throw new Error(`Keep or remove the existing ${section ? section + '.' : ''}${name} first`)
    }
    if (section === 'services') this.append(object, children(object, 'properties'), entry)
    else this.prepend(object, entry)
  }

  private replace(node: Node, value: string, change: string) {
    this.text = this.text.slice(0, node.start) + value + this.text.slice(node.end)
    inspect(this.text)
    this.changes.push(change)
  }

  /** Only the selected generator preference may change. Preserve all sibling config. */
  choose(name: string, value: string) {
    const create = property(this.object(), 'create')
    const existing = create && property(create, name)
    if (!existing) return this.add(name, JSON.stringify(value), 'create')
    if (existing.type !== 'Literal') throw new Error(`Set create.${name} explicitly`)
    if (existing.value === value) return
    this.replace(existing, JSON.stringify(value), `create.${name} = ${JSON.stringify(value)}`)
  }

  /**
   * Puts `names` on the `trusted-types` list of the app's `securityHeaders`. Where there is no list yet it becomes
   * `all`. False when this file does not write them as literals, or per stage: then the author does it.
   */
  allowPolicies(names: readonly string[], all: readonly string[]): boolean {
    const before = this.text
    try {
      const own = this.securityOptions(this.object())
      // A service without headers of its own has those of the project.
      const options = own ?? this.securityOptions(inspect(this.text).object)
      return options?.type === 'ObjectExpression' && this.listPolicies(options, names, all)
    } catch {
      this.text = before
      return false
    }
  }

  private securityOptions(object: Node): Node | undefined {
    const local = this.imported('securityHeaders', 'fyrqo/plugins')
    const plugins = property(object, 'plugins')
    const call =
      local && plugins && children(plugins, 'elements').find((item) => calls(item, local))
    return call ? unwrap(children(call, 'arguments')[0]) : property(object, 'security')
  }

  private listPolicies(options: Node, names: readonly string[], all: readonly string[]): boolean {
    const entry = `'trusted-types': [${policyNames(all)}]`
    const csp = property(options, 'csp')
    if (!csp) this.append(options, children(options, 'properties'), `csp: { ${entry} }`)
    else if (csp.type === 'Literal') this.replace(csp, `{ ${entry} }`, `csp: { ${entry} }`)
    else {
      const list = property(csp, 'trusted-types')
      const keys = children(csp, 'properties')
      if (isPerStage(Object.fromEntries(keys.map((p) => [String(keyOf(p)), true])))) return false
      if (!list) this.append(csp, keys, entry)
      else if (list.type !== 'ArrayExpression') return false
      else this.append(list, children(list, 'elements'), policyNames(names))
    }
    return true
  }

  /** What an import that is there calls `name`: its alias, or `ns.name`. */
  private imported(name: string, source: string): string | undefined {
    for (const stmt of inspect(this.text).statements) {
      if (
        stmt.type !== 'ImportDeclaration' ||
        stmt.importKind === 'type' ||
        child(stmt, 'source')?.value !== source
      )
        continue
      for (const s of children(stmt, 'specifiers')) {
        const local = nameOf(s.local)
        if (s.type === 'ImportNamespaceSpecifier' && local) return `${local}.${name}`
        if (s.type === 'ImportSpecifier' && s.importKind !== 'type' && nameOf(s.imported) === name)
          return local
      }
    }
    return undefined
  }

  use(name: string, source: string) {
    const there = this.imported(name, source)
    if (there) return there
    const { statements } = inspect(this.text)
    const top = topLevel(statements)
    const aliases = new Set(
      statements.flatMap((s) => children(s, 'specifiers').map((p) => nameOf(p.local))),
    )
    let local = name
    for (
      let n = 2;
      top.has(local) || aliases.has(local) || statements.some((s) => nameOf(s.id) === local);
      n++
    )
      local = name + n
    const entry = name === local ? name : `${name} as ${local}`
    for (const stmt of statements) {
      if (
        stmt.type !== 'ImportDeclaration' ||
        stmt.importKind === 'type' ||
        child(stmt, 'source')?.value !== source
      )
        continue
      const first = children(stmt, 'specifiers').find((s) => s.type === 'ImportSpecifier')
      if (first) {
        this.insert(first.start, entry + ', ')
        return local
      }
    }
    const offset = this.text.startsWith('#!') ? this.text.indexOf('\n') + 1 : 0
    this.insert(offset, `import { ${entry} } from '${source}'\n`)
    return local
  }

  plugin(name: string) {
    const local = this.use(name, 'fyrqo/plugins')
    const node = property(this.object(), 'plugins')
    if (!node) return this.add('plugins', `[${local}()]`)
    if (node.type !== 'ArrayExpression') throw new Error('Set plugins to an array literal first')
    const items = children(node, 'elements')
    if (items.some((item) => calls(item, local))) return
    if (items.some((item) => item.type === 'SpreadElement'))
      throw new Error('Cannot edit a plugin list with a spread')
    this.append(node, items, `${local}()`)
  }
}
