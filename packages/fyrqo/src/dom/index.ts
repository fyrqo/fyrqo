/** The current state of one connected island when `app.islands.lifecycle` is enabled. */
export type IslandState = 'waiting' | 'loading' | 'ready' | 'error'

export { mergeProps } from '#core'
export {
  attr,
  c,
  delegate,
  hydrate,
  insert,
  n,
  on,
  prop,
  render,
  spread,
  staticSlot,
  style,
  template,
  text,
} from './runtime.ts'
