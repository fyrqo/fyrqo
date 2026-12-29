/** Duoryn for the parts of the build: a server of compiled endpoints. */

export { FLAG, listOf, NUMBER, TEXT, type Type } from '../targets/types.ts'
export { ANSWER, HALF, PLAIN } from './errors.ts'
export type { HookList } from './hooks.ts'
export { lastingIn } from './lasting.ts'
export { listText, number, text } from './names.ts'
export { holdsRecord } from './origin.ts'
export { CALLS } from './outside.ts'
export type { PageFile } from './page-part.ts'
export { ENDPOINT_NEEDS, fieldName } from './print.ts'
export { duorynServer } from './serve.ts'
export {
  type AfterHook,
  type DuoCallable,
  type Endpoint,
  type EndpointInput,
  type HookFile,
  NO_HOOKS,
  NO_SERVER,
  type Pages,
  type RouteHooks,
  type ServerHooks,
  type ServerText,
} from './server-text.ts'
