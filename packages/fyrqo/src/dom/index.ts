/** The current state of one connected island when `app.islands.lifecycle` is enabled. */
export type IslandState = 'waiting' | 'loading' | 'ready' | 'error'

export { mergeProps } from '#core'
export { liveProps } from '#core/live-props'
export {
  attr,
  c,
  compare,
  delegate,
  fields,
  html,
  hydrate,
  insert,
  n,
  on,
  prop,
  render,
  rows,
  select,
  staticSlot,
  style,
  template,
  text,
} from './runtime.ts'
export { spread } from './spread.ts'
