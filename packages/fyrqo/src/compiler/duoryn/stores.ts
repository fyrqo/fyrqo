/** Stores in a server in Duoryn: each signal, computed value and plain value of one is a function that gives it. */
import type { AnyNode } from '../ast.ts'
import { asNode } from '../ast.ts'
import type { Binding } from '../rust/emit.ts'
import type { StoreMember } from '../rust/store.ts'
import { readStore, type StoreDecl } from '../rust/store-module.ts'
import type { Stored } from '../rust/typed-stores.ts'
import type { Source } from './links.ts'

/** What one of the functions is made of. */
export interface StorePart {
  /** Its name in the form of the file, which no code can have. */
  readonly name: string
  /** Where the member has its name, whose type is that of the value. */
  readonly at: number
  /** The first value, or the function that works it out. `undefined`: `signal()`. */
  readonly node: AnyNode | undefined
  readonly computed: boolean
}

export interface StoreIn {
  readonly of: Extract<Stored, { is: 'store' }>
  readonly parts: readonly StorePart[]
  /** The names of the setup, for its values. */
  readonly locals: ReadonlyMap<string, Binding>
}

/** The store that the constant `name` of `source` defines, if it does. `path`: the name of a function of the file in the form. */
export function storeIn(
  source: Source,
  name: string,
  path: (name: string) => string,
): StoreIn | undefined {
  const node = source.scan.constants.get(name)?.node
  const store = node && readStore(fileOf(source), name, node)
  if (!store) return undefined
  const slot = (at: number): string => `${name}.${store.slots[at]?.local}.${at}`
  const own = (fn: string): string => `${name}.${fn.slice(fn.lastIndexOf(':') + 1)}`
  const { id, members } = store.shape
  const scope = store.scope.toLowerCase()
  const stored = (member: StoreMember): Stored => {
    if (member.kind === 'action') return { is: 'action', id, scope }
    if (member.kind === 'lost') return { is: 'lost', id, scope, why: member.why }
    const is = member.kind === 'signal' || member.kind === 'computed' ? 'signal' : 'plain'
    return { is, id, scope, path: path('slot' in member ? slot(member.slot) : own(member.fn)) }
  }
  return {
    of: {
      is: 'store',
      id,
      scope,
      members: new Map([...members].map(([key, member]) => [key, stored(member)])),
    },
    parts: partsOf(store, slot, own),
    locals: new Map(
      [...store.locals].map(([key, member]) => [key, { kind: 'stored', of: stored(member) }]),
    ),
  }
}

const partsOf = (
  { slots, fns }: StoreDecl,
  slot: (at: number) => string,
  own: (fn: string) => string,
): StorePart[] => [
  ...slots.map(({ at, init }, i) => ({ name: slot(i), at, node: asNode(init), computed: false })),
  ...fns
    .filter(({ kind }) => kind !== 'action')
    .map(({ name, at, node }) => ({ name: own(name), at, node, computed: true })),
]

const fileOf = ({ file, text, scan }: Source) => ({
  file,
  source: text,
  rust: '',
  drawn: true as const,
  taken: (local: string) => {
    const { source, imported } = scan.imports.get(local) ?? {}
    return source !== undefined && imported !== undefined ? { source, name: imported } : undefined
  },
})
