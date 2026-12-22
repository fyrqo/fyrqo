/** Private RFC 0030 trial. Only emit operations whose semantics the native library implements. */
import { parseSync } from 'oxc-parser'
import { type AnyNode, asNode, asNodes } from '../../packages/fyrqo/src/compiler/ast.ts'
import { PortableError } from '../../packages/fyrqo/src/compiler/rust/errors.ts'

export interface Hooks {
  locals: Map<string, string>
  headers: [string, string][]
}

type Field = { kind: 'literal'; value: string } | { kind: 'text' | 'length'; variable: string }

export interface Endpoint {
  queries: { variable: string; key: string; fallback: string }[]
  fields: [string, Field][]
}

/** Source offsets come from oxc, including TypeScript annotations and comments. */
export class Module {
  readonly body: AnyNode[]
  constructor(
    readonly file: string,
    readonly source: string,
  ) {
    const parsed = parseSync(file, source, { lang: file.endsWith('.tsx') ? 'tsx' : 'ts' })
    const error = parsed.errors[0]
    if (error) this.fail(undefined, error.message)
    this.body = asNodes(parsed.program.body)
  }

  fail(node: AnyNode | undefined, message: string): never {
    throw new PortableError(`Duoryn trial — ${message}`, this.file, this.source, node?.start ?? 0)
  }

  node(value: unknown, type: string, parent: AnyNode): AnyNode {
    const n = asNode(value)
    if (!n || n.type !== type) this.fail(n ?? parent, `expected ${type}`)
    return n
  }

  literal(value: unknown, parent: AnyNode): string {
    const n = this.node(value, 'Literal', parent)
    if (typeof n.value !== 'string') this.fail(n, 'expected a string literal')
    return n.value
  }

  name(value: unknown, parent: AnyNode): string {
    const n = this.node(value, 'Identifier', parent)
    if (typeof n.name !== 'string') this.fail(n, 'expected an identifier')
    return n.name
  }

  path(value: unknown, parent: AnyNode): string {
    const n = asNode(value)
    if (n?.type === 'MemberExpression' && !n.computed && !n.optional)
      return `${this.path(n.object, n)}.${this.name(n.property, n)}`
    return this.name(value, parent)
  }

  properties(node: AnyNode): [string, AnyNode][] {
    const seen = new Set<string>()
    return asNodes(node.properties).map((item) => {
      const value = asNode(item.value)
      if (
        !value ||
        item.type !== 'Property' ||
        item.computed ||
        item.method ||
        item.kind !== 'init'
      )
        this.fail(item, 'only simple object fields are portable')
      const name = this.name(item.key, item)
      if (seen.has(name) || name === '__proto__') this.fail(item, `ambiguous field ${name}`)
      seen.add(name)
      return [name, value]
    })
  }

  statements(fn: AnyNode): AnyNode[] {
    if (fn.generator) this.fail(fn, 'generators are unsupported')
    return asNodes(this.node(fn.body, 'BlockStatement', fn).body)
  }

  constant(node: AnyNode): [string, AnyNode] {
    const declarations = asNodes(node.declarations)
    const first = declarations[0]
    const init = asNode(first?.init)
    if (node.kind !== 'const' || declarations.length !== 1 || !first || !init)
      this.fail(node, 'expected a single initialized const')
    return [this.name(first.id, first), init]
  }

  hooks(): Hooks {
    const hooks: Hooks = { locals: new Map(), headers: [] }
    const functions = new Map<string, AnyNode>()
    for (const node of this.body) {
      if (node.type === 'ImportDeclaration' && node.importKind === 'type') continue
      if (node.type === 'FunctionDeclaration') {
        functions.set(this.name(node.id, node), node)
        continue
      }
      if (node.type !== 'ExportNamedDeclaration') this.fail(node, 'unsupported hooks module')
      const [phase, init] = this.constant(this.node(node.declaration, 'VariableDeclaration', node))
      if (init.type !== 'ArrayExpression') this.fail(init, 'expected a hook array')
      for (const ref of asNodes(init.elements)) {
        const fn = functions.get(this.name(ref, init))
        if (!fn) this.fail(ref, 'unknown hook')
        const statements = this.statements(fn)
        const statement = statements[0]
        if (statements.length !== 1 || !statement) this.fail(fn, 'expected a single hook operation')
        if (phase === 'before' && statement.type === 'ReturnStatement') {
          const obj = this.properties(this.node(statement.argument, 'ObjectExpression', statement))
          const locals = obj[0]?.[1]
          if (obj.length !== 1 || obj[0]?.[0] !== 'locals' || locals?.type !== 'ObjectExpression')
            this.fail(statement, 'expected literal locals')
          for (const [key, value] of this.properties(locals))
            hooks.locals.set(key, this.literal(value, locals))
        } else if (phase === 'after' && statement.type === 'ExpressionStatement') {
          const call = this.node(statement.expression, 'CallExpression', statement)
          const args = asNodes(call.arguments)
          if (this.path(call.callee, call) !== 'response.headers.set' || args.length !== 2)
            this.fail(call, 'expected response.headers.set')
          hooks.headers.push([this.literal(args[0], call), this.literal(args[1], call)])
        } else this.fail(statement, 'unsupported hook operation')
      }
    }
    return hooks
  }

  endpoint(hooks: Hooks): Endpoint {
    const result: Endpoint = { queries: [], fields: [] }
    const bindings = new Map<string, string>()
    let json = false
    let found = false
    for (const node of this.body) {
      if (node.type === 'ImportDeclaration') {
        if (node.importKind === 'type') continue
        if (this.literal(node.source, node) !== 'fyrqo/server')
          this.fail(node, 'unsupported server import')
        for (const spec of asNodes(node.specifiers)) {
          if (spec.importKind === 'type') continue
          if (this.name(spec.imported, spec) !== 'json' || this.name(spec.local, spec) !== 'json')
            this.fail(spec, 'expected the json helper')
          json = true
        }
        continue
      }
      if (node.type !== 'ExportNamedDeclaration')
        this.fail(node, 'expected an exported GET handler')
      const fn = this.node(node.declaration, 'FunctionDeclaration', node)
      const params = asNodes(fn.params)
      if (found || this.name(fn.id, fn) !== 'GET' || params.length !== 1)
        this.fail(fn, 'expected one GET(ctx) handler')
      const ctx = this.name(params[0], fn)
      if (ctx === 'json') this.fail(fn, 'parameter hides the imported json helper')
      const statements = this.statements(fn)
      const last = statements.pop()
      for (const stmt of statements) {
        const [name, init] = this.constant(stmt)
        if (name === ctx || name === 'json' || bindings.has(name))
          this.fail(stmt, 'shadowed query binding')
        if (init.type !== 'LogicalExpression' || init.operator !== '??')
          this.fail(init, 'expected searchParams.get(key) ?? fallback')
        const call = this.node(init.left, 'CallExpression', init)
        const args = asNodes(call.arguments)
        if (this.path(call.callee, call) !== `${ctx}.url.searchParams.get` || args.length !== 1)
          this.fail(call, 'unsupported query access')
        const variable = `query${bindings.size}`
        result.queries.push({
          variable,
          key: this.literal(args[0], call),
          fallback: this.literal(init.right, init),
        })
        bindings.set(name, variable)
      }
      if (last?.type !== 'ReturnStatement' || !json)
        this.fail(last ?? fn, 'expected return json(object)')
      const call = this.node(last.argument, 'CallExpression', last)
      const args = asNodes(call.arguments)
      if (this.name(call.callee, call) !== 'json' || args.length !== 1)
        this.fail(call, 'only json(object) is supported')
      for (const [key, value] of this.properties(this.node(args[0], 'ObjectExpression', call))) {
        if (value.type === 'Literal') {
          result.fields.push([key, { kind: 'literal', value: this.literal(value, call) }])
          continue
        }
        const path = this.path(value, call)
        const prefix = `${ctx}.locals.`
        if (path.startsWith(prefix)) {
          const local = hooks.locals.get(path.slice(prefix.length))
          if (local === undefined) this.fail(value, `unknown local ${path}`)
          result.fields.push([key, { kind: 'literal', value: local }])
          continue
        }
        const length = path.endsWith('.length')
        const variable = bindings.get(length ? path.slice(0, -7) : path)
        if (!variable) this.fail(value, `unknown binding ${path}`)
        result.fields.push([key, { kind: length ? 'length' : 'text', variable }])
      }
      found = true
    }
    if (!found) this.fail(undefined, 'missing GET handler')
    return result
  }
}

export const quote = (s: string) => JSON.stringify(s)

export const methodGuard = [
  'if req.method != "GET" && req.method != "HEAD" {',
  'assert(responseHeader("Allow", "GET"))',
  'return Response { status: 405, contentType: "text/plain; charset=utf-8", body: "Method Not Allowed" }',
  '}',
]

export function emitEndpoint(endpoint: Endpoint, headers: Hooks['headers']): string {
  const lines = endpoint.queries.map(
    ({ variable, key, fallback }) =>
      'let ' +
      variable +
      ' = queryValue(requestQuery(), ' +
      quote(key) +
      ', ' +
      quote(fallback) +
      ')',
  )
  for (const [name, value] of headers)
    lines.push(`assert(responseHeader(${quote(name)}, ${quote(value)}))`)
  lines.push(...methodGuard)
  const pieces = [quote('{')]
  for (const [i, [key, value]] of endpoint.fields.entries()) {
    pieces.push(quote(`${(i ? ',' : '') + JSON.stringify(key)}:`))
    if (value.kind === 'literal') pieces.push(quote(JSON.stringify(value.value)))
    else if (value.kind === 'length') pieces.push(`intText(utf16Length(${value.variable}))`)
    else pieces.push(`jsonQuote(${value.variable})`)
  }
  pieces.push(quote('}'))
  lines.push(`return apiJson(200, ${pieces.join(' + ')})`)
  return lines.join('\n')
}
