import { unwrapTs } from '../ast.ts'
import type { Binding, Emitter, Node, Scope } from './emit.ts'

/**
 * Compile a single read-modify-write. Only value operations on the current value and
 * snapshots can run under the lock. In particular, evaluate other module reads and
 * constants (which can be Rust functions) before entering the critical section.
 */
export function stateTransform(
  em: Emitter,
  state: Extract<Binding, { kind: 'state' }>,
  right: Node,
  scope: Scope,
): string {
  const inner = scope.child()
  const current = em.uid('__current')
  const inputs: string[] = []
  const pure = (node: Node): boolean => {
    const e = unwrapTs(node)
    switch (e.type) {
      case 'Literal':
        return true
      case 'Identifier': {
        const name: string = e.name
        if (inner.vars.has(name)) return true
        const binding = scope.get(name)
        if (!binding) return ['undefined', 'NaN', 'Infinity'].includes(name)
        if (binding.kind !== 'value' && binding.kind !== 'state') return false
        const self = binding.kind === 'state' && binding.rust === state.rust
        const rust = self ? current : em.uid('__input')
        if (!self) inputs.push(`let ${rust} = ${em.expr(e, scope)};`)
        inner.set(name, { kind: 'value', rust })
        return true
      }
      case 'ArrayExpression':
        return e.elements.every((el: Node | null) => !el || pure(el))
      case 'ObjectExpression':
        return e.properties.every(pure)
      case 'Property':
        return e.kind === 'init' && !e.method && (!e.computed || pure(e.key)) && pure(e.value)
      case 'UnaryExpression':
      case 'SpreadElement':
        return pure(e.argument)
      case 'BinaryExpression':
        return pure(e.left) && pure(e.right)
      case 'MemberExpression':
        return !e.optional && pure(e.object) && (!e.computed || pure(e.property))
      case 'CallExpression': {
        const method = unwrapTs(e.callee)
        return (
          method.type === 'MemberExpression' &&
          !method.computed &&
          !method.optional &&
          !e.optional &&
          ['slice', 'concat'].includes(method.property.name) &&
          pure(method.object) &&
          e.arguments.every(pure)
        )
      }
      default:
        return false
    }
  }
  if (!pure(right))
    em.fail(
      right,
      'Only pure value transforms are portable in a module read-modify-write. Compute other inputs first or use an app store.',
    )
  return `{ ${inputs.join(' ')} ${state.rust}.transform(${state.init}, |${current}| Ok(${em.expr(right, inner)}))?; }`
}
