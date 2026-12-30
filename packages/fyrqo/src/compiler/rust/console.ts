/**
 * `console.log(…)` in portable code: the Rust server writes the line (`fyrqo::console`). An argument that portable code
 * can't run and that only reads (`JSON.stringify(user, null, 2)`) does not stop the build, as no answer depends on it.
 * Its code stands in the line for its value, and the build warns.
 */
import { unwrapTs } from '../ast.ts'
import { PortableError } from '../targets/errors.ts'
import type { EmitContext, Node, Scope } from './emit.ts'
import { type Origin, onlyReads } from './reads.ts'

/** What this module needs of the emitter. */
export interface ConsoleEmitter {
  ctx: EmitContext
  expr(node: Node, scope: Scope): string
  inRust(node: Node, scope: Scope): string
}

/** The methods that write a line, and where. The others (`time`, `count`, `group`, `table`) write nothing. */
export const WRITERS: ReadonlyMap<unknown, 'out' | 'err'> = new Map([
  ['log', 'out'],
  ['info', 'out'],
  ['debug', 'out'],
  ['warn', 'err'],
  ['error', 'err'],
])

/** A call of `console` as a statement. What its arguments do happens in any case. `origin`: see `onlyReads`. */
export function logged(
  em: ConsoleEmitter,
  e: Node,
  scope: Scope,
  origin: (name: string) => Origin,
): string {
  const list = (elements: Node[]): Node => ({ ...e, type: 'ArrayExpression', elements })
  /** The argument, or its code as a text when only that is left to write. */
  const readable = (arg: Node): Node => {
    const value = unwrapTs(arg.type === 'SpreadElement' ? arg.argument : arg)
    try {
      em.inRust(value, scope)
      return arg
    } catch (error) {
      if (!(error instanceof PortableError)) throw error
      // It does more than give a value for the log: then it runs, as JavaScript, or stops the build.
      if (!/Function/.test(value.type) && !onlyReads(value, origin)) {
        em.expr(value, scope)
        return arg
      }
      em.ctx.tsOnly?.push(
        `${error.message.split('\n')[0]} The log of the Rust server has the code of this argument in place of its value.`,
      )
      const code = em.ctx.source.slice(value.start, value.end).replace(/\s+/g, ' ')
      return { ...value, type: 'Literal', value: `<${code}>` }
    }
  }
  let values: string
  try {
    values = em.inRust(list(e.arguments), scope)
  } catch {
    values = em.expr(list(e.arguments.map(readable)), scope)
  }
  const writer = WRITERS.get(unwrapTs(e.callee).property.name)
  return writer ? `fyrqo::console::${writer}(&${values});` : `let _ = ${values};`
}
