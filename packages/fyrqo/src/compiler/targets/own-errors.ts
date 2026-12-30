/** The operations of the form for errors of the app's own classes, for a target with types. */
import type { Value } from './form.ts'

/** `value instanceof NotFound`. `mark`: what stands for the class. */
export interface IsOwn {
  op: 'isOwn'
  value: Value
  mark: string
  at: number
}

/** The fields and the message of an error, as one text. `first`: the message, or the text of the class above. */
export interface Carries {
  op: 'carries'
  names: readonly string[]
  values: readonly Value[]
  first: Value | undefined
  above: boolean
  at: number
}

/** `new NotFound(id)`, thrown. `marks`: what stands for its class and for those above it. */
export interface OwnFailure {
  is: 'own'
  label: string
  marks: readonly string[]
  text: Value
}
