/** Duoryn for the parts of the build: a server of compiled endpoints. */

export { FLAG, listOf, NUMBER, type RecordType, TEXT, type Type } from '../targets/types.ts'
export { asksSite } from './addresses.ts'
export type { RecordNames } from './endpoint.ts'
export { ANSWER, HALF, PLAIN } from './errors.ts'
export { GIVEN, type GivenConstant, givenCode } from './given.ts'
export type { HookList } from './hooks.ts'
export { lastingIn, waitingIn } from './lasting.ts'
export type { Images } from './links.ts'
export { ENDPOINT_NEEDS, listText, number, PREFERENCES, tableOf, text } from './names.ts'
export { holdsNames, holdsRecord } from './origin.ts'
export { CALLS } from './outside.ts'
export type { PageFile } from './page-part.ts'
export { fits, isShort } from './patterns.ts'
export { fieldName } from './record-types.ts'
export { FORM, SEARCH_OF, SENT } from './search.ts'
export { duorynServer } from './serve.ts'
export {
  type AfterHook,
  type DuoCallable,
  type Endpoint,
  type EndpointInput,
  type HookFile,
  type MethodHooks,
  type NativeSource,
  type Natives,
  NO_HOOKS,
  NO_SERVER,
  type Pages,
  type RouteHooks,
  type ServerHooks,
  type ServerText,
} from './server-text.ts'
export { LANGUAGES, type Language, SPEECH_MODULE, type Speech } from './speech.ts'
