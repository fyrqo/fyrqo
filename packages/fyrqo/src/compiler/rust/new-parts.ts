/** What the code makes new, so that nobody else has it: `{ ...order, lines: order.lines.map((line) => ({ ...line })) }`. */
import { type AnyNode, asNode, asNodes, unwrapTs } from '../ast.ts'
import { nameOf } from '../routes.ts'
import { isClone } from './nodes.ts'
import { type Names, partName } from './uses.ts'

/** The methods that give a new list with the items of the one that they are called on. */
const SAME_ITEMS = /^(filter|slice|toSorted|toReversed)$/
/** Those that change the list, and give it. */
const SAME_LIST = /^(sort|reverse)$/
/** Those that give a new list of texts or of other items. */
const NEW_LIST = /^(map|flatMap|flat|concat|split|toSpliced|with)$/

/** What a function gives, when that is all that it does. */
function givenBy(fn: unknown): AnyNode | undefined {
  const node = asNode(fn)
  if (node?.type !== 'ArrowFunctionExpression' && node?.type !== 'FunctionExpression')
    return undefined
  const body = asNode(node.body)
  if (!body || !Array.isArray(body.body)) return body && unwrapTs(body)
  const [only, more] = asNodes(body.body)
  return only?.type === 'ReturnStatement' && !more ? asNode(only.argument) : undefined
}

/** `JSON.parse(text)`, `await request.json()` and `structuredClone(order)`: all that is in it is new as well. */
export function isWhole(node: AnyNode): boolean {
  const of = unwrapTs(node)
  if (of.type === 'AwaitExpression') {
    const call = asNode(of.argument)
    const callee = call?.type === 'CallExpression' ? asNode(call.callee) : undefined
    const on = asNode(callee?.object)
    const name = on?.type === 'MemberExpression' ? nameOf(on.property) : nameOf(on)
    return nameOf(callee?.property) === 'json' && name === 'request'
  }
  const callee = of.type === 'CallExpression' ? asNode(of.callee) : undefined
  const isParsed = nameOf(callee?.object) === 'JSON' && nameOf(callee?.property) === 'parse'
  return isClone(of) || (isParsed && callee?.type === 'MemberExpression')
}

/** Whether `value` is new, and all that `names` lead through from there, the last one included. */
export function isNewAt(value: AnyNode, names: Names): boolean {
  const node = unwrapTs(value)
  if (isWhole(node)) return true
  switch (node.type) {
    case 'Literal':
    case 'TemplateLiteral':
      return true
    case 'ConditionalExpression':
      return ['consequent', 'alternate'].every((key) => isNewPart(node[key], names))
    case 'LogicalExpression':
      return ['left', 'right'].every((key) => isNewPart(node[key], names))
    case 'ArrayExpression':
      return (
        names.length === 0 ||
        asNodes(node.elements).every((item) => {
          if (item.type !== 'SpreadElement') return isNewAt(item, names.slice(1))
          return isNewPart(item.argument, names)
        })
      )
    case 'ObjectExpression':
      return names.length === 0 || fieldsNew(node, names)
    case 'NewExpression':
      return isNewPlace(node, names)
    case 'CallExpression':
      return givesNew(node, names)
    default:
      return false
  }
}

const isNewPart = (value: unknown, names: Names): boolean => {
  const node = asNode(value)
  return !!node && isNewAt(node, names)
}

/** Whether what an object literal has under the first of `names` is new. */
function fieldsNew(object: AnyNode, [first, ...rest]: Names): boolean {
  let isNew = true
  for (const one of asNodes(object.properties)) {
    if (one.type === 'SpreadElement') isNew = isNew && isNewPart(one.argument, [first, ...rest])
    else {
      const name = one.computed === true ? undefined : partName(one.key)
      if (name !== undefined && first !== undefined && name !== first) continue
      const isOwn = one.kind === 'init' && one.method !== true && isNewPart(one.value, rest)
      // It takes the place of what a spread in front of it brought.
      isNew = name !== undefined && name === first ? isOwn : isNew && isOwn
    }
  }
  return isNew
}

/** `new Map()`, `new Array(3)` and `new Date()`, which have nothing of others in them. */
function isNewPlace(node: AnyNode, names: Names): boolean {
  const made = nameOf(node.callee)
  const given = asNodes(node.arguments).length
  if (made === 'URL' || made === 'Date' || (made === 'Array' && given < 2)) return true
  return (made === 'Map' || made === 'Set') && (names.length === 0 || given === 0)
}

function givesNew(call: AnyNode, names: Names): boolean {
  const callee = asNode(call.callee)
  const [method, on] = [nameOf(callee?.property), asNode(callee?.object)]
  if (callee?.type !== 'MemberExpression' || callee.computed === true || !method || !on)
    return false
  const args = asNodes(call.arguments)
  const items = names.slice(1)
  if (nameOf(on) === 'Array' && method === 'from') {
    const [, makes] = args
    return names.length === 0 || (!!makes && isNewPart(givenBy(makes), items))
  }
  if (method === 'fill') {
    // One object in all places, unless it is none.
    const isPlain = names.length === 0 || asNode(args[0])?.type === 'Literal'
    return isPlain && isNewAt(on, names)
  }
  if (SAME_LIST.test(method)) return isNewAt(on, names)
  if (names.length === 0) return SAME_ITEMS.test(method) || NEW_LIST.test(method)
  if (SAME_ITEMS.test(method)) return isNewAt(on, names)
  return method === 'map' && isNewPart(givenBy(args[0]), items)
}
