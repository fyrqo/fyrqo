/**
 * Other ways to write what a file does with names of its own, for names that nothing outside of the file knows and that
 * all of its uses are clear of. The syntax of the file is changed here once, as in `respell.ts`.
 */

import { type AnyNode, asNode, asNodes, isNode, unwrapTs } from '../ast.ts'
import { nameOf, patternNames } from '../routes.ts'

interface Taking {
  readonly fn: AnyNode
  /** The place of the parameter that takes the rest. */
  readonly at: number
}

/** What the file says of each name: the functions that it gives one to, its calls, and how often it stands anywhere. */
class Names {
  readonly fns = new Map<string, Taking>()
  readonly calls = new Map<string, AnyNode[]>()
  /** `new TextEncoder()` under a name, and what holds it. */
  readonly coders = new Map<string, { init: AnyNode; around: AnyNode }>()
  /** `name.method` where it is called. */
  readonly members = new Map<string, AnyNode[]>()
  readonly counts = new Map<string, number>()
  readonly outside = new Set<string>()

  private function(name: string | undefined, fn: AnyNode | undefined): void {
    if (name === undefined || !fn || !/Function/.test(fn.type)) return
    const at = asNodes(fn.params).findIndex(({ type }) => type === 'RestElement')
    if (at >= 0) this.fns.set(name, { fn, at })
  }

  private declared(name: string | undefined, init: AnyNode | undefined, around: AnyNode): void {
    const value = init && unwrapTs(init)
    this.function(name, value)
    const isCoder =
      value?.type === 'NewExpression' && /^Text(En|De)coder$/.test(nameOf(value.callee) ?? '')
    if (name !== undefined && value && isCoder && asNodes(value.arguments).length === 0)
      this.coders.set(name, { init: value, around })
  }

  visit(node: AnyNode): void {
    if (node.type === 'Identifier') {
      const name = nameOf(node) ?? ''
      this.counts.set(name, (this.counts.get(name) ?? 0) + 1)
    }
    if (node.type === 'FunctionDeclaration') this.function(nameOf(node.id), node)
    if (node.type === 'VariableDeclaration' && node.kind === 'const')
      for (const { id, init } of asNodes(node.declarations))
        this.declared(nameOf(id), asNode(init), node)
    if (node.type === 'CallExpression') {
      const name = nameOf(node.callee)
      if (name !== undefined) this.calls.set(name, [...(this.calls.get(name) ?? []), node])
      const callee = asNode(node.callee)
      const on = callee?.type === 'MemberExpression' ? nameOf(callee.object) : undefined
      if (callee && on !== undefined)
        this.members.set(on, [...(this.members.get(on) ?? []), callee])
    }
    if (node.type.startsWith('Export')) {
      const declared = asNode(node.declaration)
      const names = [
        nameOf(declared?.id),
        ...asNodes(declared?.declarations).flatMap(({ id }) => patternNames(id, [])),
      ]
      for (const name of names) if (name !== undefined) this.outside.add(name)
    }
    for (const [key, part] of Object.entries(node)) {
      if (key === 'parent') continue
      const isName = (key === 'property' || key === 'key') && node.computed !== true
      // `{ sum }` has the name as a value.
      if (isName && node.shorthand !== true) continue
      for (const one of [part].flat()) if (isNode(one)) this.visit(one)
    }
  }
}

/** `encoder.encode(text)`, where `encoder` is `new TextEncoder()`: one has nothing that another has not. */
function codersInPlace(names: Names): void {
  for (const [name, { init, around }] of names.coders) {
    const members = names.members.get(name) ?? []
    if (names.outside.has(name) || names.counts.get(name) !== members.length + 1) continue
    for (const member of members) {
      const { start, end } = asNode(member.object) ?? member
      member.object = { ...init, start, end }
    }
    around.declarations = asNodes(around.declarations).filter(({ id }) => nameOf(id) !== name)
    if (asNodes(around.declarations).length === 0) around.type = 'EmptyStatement'
  }
}

export function respellNames(program: AnyNode): void {
  const names = new Names()
  names.visit(program)
  codersInPlace(names)
  restLists(names)
}

/** `function sum(...all: number[])` takes a list, and `sum(1, 2)` gives it one. */
function restLists(names: Names): void {
  for (const [name, { fn, at }] of names.fns) {
    const calls = names.calls.get(name) ?? []
    if (names.outside.has(name) || names.counts.get(name) !== calls.length + 1) continue
    const isClear = calls.every((call) => {
      const args = asNodes(call.arguments)
      return args.length >= at && !args.slice(0, at).some(({ type }) => type === 'SpreadElement')
    })
    const params = asNodes(fn.params)
    const rest = params[at]
    const takes = asNode(rest?.argument)
    if (!isClear || !rest || takes?.type !== 'Identifier') continue
    fn.rests = true
    fn.params = [...params.slice(0, at), { ...takes, typeAnnotation: rest.typeAnnotation }]
    for (const call of calls) {
      const args = asNodes(call.arguments)
      const elements = args.slice(at)
      const [start, end] = [elements[0]?.start ?? call.end, elements.at(-1)?.end ?? call.end]
      call.arguments = [...args.slice(0, at), { type: 'ArrayExpression', elements, start, end }]
    }
  }
}
