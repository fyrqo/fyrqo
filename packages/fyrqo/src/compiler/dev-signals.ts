import type { Program } from 'oxc-parser'
import { asNode, asNodes } from './ast.ts'
import type { SourceEdits } from './edits.ts'
import type { IslandSite } from './islands.ts'

export const DEV_SIGNALS = 'fyrqo.dev.signals'

/**
 * Instrument only direct component-local signal declarations, never module state, effects,
 * conditional branches or loops. A changed initializer gets a new slot even if its name stays.
 */
export function devSignals(
  program: Program,
  sites: IslandSite[],
  edits: SourceEdits,
  runtime: string,
): string | undefined {
  const names = new Set<string>()
  for (const stmt of program.body) {
    if (stmt.type !== 'ImportDeclaration' || !['fyrqo', '@fyrqo/core'].includes(stmt.source.value))
      continue
    for (const item of stmt.specifiers) {
      if (item.type !== 'ImportSpecifier') continue
      const imported =
        item.imported.type === 'Identifier' ? item.imported.name : item.imported.value
      if (imported === 'signal') names.add(item.local.name)
    }
  }
  if (!names.size) return
  const source = edits.original
  let count = 0
  const instrument = (name: unknown, fn: unknown) => {
    if (typeof name !== 'string' || !sites.some((site) => site.name === name)) return
    const block = asNode(asNode(fn)?.body)
    if (block?.type !== 'BlockStatement') return
    for (const stmt of asNodes(block.body)) {
      if (stmt.type !== 'VariableDeclaration') continue
      for (const item of asNodes(stmt.declarations)) {
        const local = asNode(item.id)
        const call = asNode(item.init)
        if (local?.type !== 'Identifier' || call?.type !== 'CallExpression') continue
        const callee = asNode(call.callee)
        if (
          callee?.type !== 'Identifier' ||
          typeof callee.name !== 'string' ||
          !names.has(callee.name)
        )
          continue
        const signature = Bun.hash(source.slice(call.start, call.end)).toString(36)
        const slot = JSON.stringify(`${local.name}:${signature}`)
        edits.prependRight(call.start, `_$hotSignal(${JSON.stringify(name)},${slot},`)
        edits.appendLeft(call.end, ')')
        count++
      }
    }
  }
  for (const stmt of asNodes(program.body)) {
    const decl = asNode(stmt.declaration) ?? stmt
    if (decl.type === 'FunctionDeclaration') instrument(asNode(decl.id)?.name, decl)
    if (decl.type === 'VariableDeclaration') {
      for (const item of asNodes(decl.declarations)) instrument(asNode(item.id)?.name, item.init)
    }
  }
  if (!count) return
  return `import { hydrate as _$hotHydrate, render as _$hotRender } from ${JSON.stringify(runtime)}
function _$hotState(){return globalThis[Symbol.for(${JSON.stringify(DEV_SIGNALS)})]}
function _$hotSignal(name,key,value){_$hotState()?.capture(name,key,value);return value}
function _$hotMount(run){return (start,el)=>{const state=_$hotState(); return state ? state.mount(run,start,el) : run(start,el)}}
export const __fh=_$hotMount(_$hotHydrate),__fr=_$hotMount(_$hotRender)`
}
