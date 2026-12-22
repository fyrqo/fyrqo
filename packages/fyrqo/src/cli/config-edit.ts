import { parseSync } from 'oxc-parser'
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

function inspect(text: string) {
  const { program, errors } = parseSync('config.ts', text)
  const statements = isNode(program) ? children(program, 'body') : []
  const object = configObject(statements, true)
  if (errors.length || !object)
    throw new Error('Use a default export with a literal config object to edit it automatically')
  return { object, statements }
}

/** Insert at syntax nodes only. Retain original comments, indentation and line endings. */
export class ConfigEdit {
  readonly changes: string[] = []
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
    this.changes.push(value.trim())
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

  /** Only the selected generator preference may change. Preserve all sibling config. */
  choose(name: string, value: string) {
    const create = property(this.object(), 'create')
    const existing = create && property(create, name)
    if (!existing) return this.add(name, JSON.stringify(value), 'create')
    if (existing.type !== 'Literal') throw new Error(`Set create.${name} explicitly`)
    if (existing.value === value) return
    this.text =
      this.text.slice(0, existing.start) + JSON.stringify(value) + this.text.slice(existing.end)
    inspect(this.text)
    this.changes.push(`create.${name} = ${JSON.stringify(value)}`)
  }

  use(name: string, source: string) {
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
      const namespace = children(stmt, 'specifiers').find(
        (s) => s.type === 'ImportNamespaceSpecifier',
      )
      const binding = namespace && nameOf(namespace.local)
      if (binding) return `${binding}.${name}`
      const named = children(stmt, 'specifiers').filter((s) => s.type === 'ImportSpecifier')
      const existing = named.find((s) => s.importKind !== 'type' && nameOf(s.imported) === name)
      if (existing && nameOf(existing.local)) return nameOf(existing.local) ?? local
      const first = named[0]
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
    if (
      items.some((item) => {
        const callee = child(item, 'callee')
        if (callee?.type === 'MemberExpression' && !callee.computed)
          return `${nameOf(callee.object)}.${nameOf(callee.property)}` === local
        return nameOf(callee) === local
      })
    )
      return
    if (items.some((item) => item.type === 'SpreadElement'))
      throw new Error('Cannot edit a plugin list with a spread')
    this.append(node, items, `${local}()`)
  }
}
