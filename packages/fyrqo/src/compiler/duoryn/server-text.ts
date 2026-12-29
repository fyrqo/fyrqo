/** What a server in Duoryn is compiled from, and what comes out: `duorynServer()` in `module.ts` makes the one of the other. */

import type { PortableError } from '../targets/errors.ts'
import type { Type } from '../targets/types.ts'
import type { DuoFunction, InputPart } from './endpoint.ts'
import type { HookList } from './hooks.ts'
import type { PageFile } from './page-part.ts'
import type { SchemasOf } from './unit.ts'

/** A function of a `.duo` file that endpoints may call. */
export interface DuoCallable extends DuoFunction {
  /** The import and the name in it: `duo:lib/primes`, `primes`. */
  readonly from: string
  readonly exported: string
}

/** What the options of an app mean for its compiled code. */
export interface Asks {
  /** The app limits its calls to one host (`server.fetch.connectionsPerHost`). */
  readonly perHost?: boolean
  /**
   * `security.report` compares the scripts of each page, and these of its headers, with those that the build knows. Code
   * that could make a difference stays JavaScript, which reports it.
   */
  readonly compared?: ReadonlySet<string> | undefined
  /** The app hears of errors (`handleError`): the JavaScript answers the request again and tells it. */
  readonly told?: boolean | undefined
  readonly schemas?: SchemasOf | undefined
  /** The app's `src/hooks.ts` with its text, and which hooks it has. */
  readonly hooks?:
    | {
        readonly file: string
        readonly text: string
        readonly lists: readonly HookList[]
      }
    | undefined
}

/** The pages of a server, by the absolute paths of their files. */
export interface Pages {
  /** Each file with its text. */
  readonly files: ReadonlyMap<string, PageFile & { readonly text: string }>
  /** `layouts`: the outermost first. */
  readonly routes: readonly { readonly page: string; readonly layouts: readonly string[] }[]
  /** Where the browser finds the code of the islands of a file, by its absolute path. */
  readonly urls?: (file: string) => string | undefined
}

/** A compiled endpoint. */
export interface Endpoint {
  readonly file: string
  readonly method: string
  /** Its function, which takes the request and then `inputs`, each made by its `taker`. */
  readonly name: string
  readonly inputs: readonly EndpointInput[]
  /** It changes something outside of the program. */
  readonly acts?: boolean
  /** Of a page, whose function gives a `Shown`: the functions of its layouts, the outermost first. */
  readonly layouts?: readonly string[]
  /** It may have islands, and some of them start with the page (`client:load`). */
  readonly islands?: 'load' | 'later' | undefined
}

/** A checked input of an endpoint. */
export interface EndpointInput {
  readonly part: InputPart
  /** The function that makes it of checked JSON. */
  readonly taker: string
  /** The function that tells whether JSON has the fields of the type alone, where the endpoint shows them all. */
  readonly exact?: string | undefined
  readonly type: Type
  /** What Duoryn calls the type, and those in it: `typeCode()`. */
  readonly named: (type: Type) => string
}

/** The endpoints of a server, and all functions, records and constants that they need. */
export interface ServerText {
  readonly code: string
  /** The standard modules that it uses. */
  readonly modules: readonly string[]
  readonly endpoints: readonly Endpoint[]
  /** The functions of the app's hooks. */
  readonly hooks: ServerHooks
  /** Why the endpoints of the other files have no form. */
  readonly stays: readonly PortableError[]
  /** Why a hook has no form, and with it no endpoint. */
  readonly around?: readonly PortableError[]
}

/** The functions of the hooks that run around each route, in the order of their lists. */
export interface ServerHooks {
  readonly before: readonly string[]
  /** `throws`: whether it gives a `Result`. */
  readonly after: readonly { readonly name: string; readonly throws: boolean }[]
  /** What stands before `resolve()` in `handle`, around all of the others, and what stands behind it. */
  readonly handle?: string | undefined
  readonly handled?: { readonly name: string; readonly throws: boolean } | undefined
  /** The fields of `ctx.locals` that `after` reads, by their name in Duoryn: without one, the JavaScript answers. */
  readonly needed: readonly string[]
}

export const NO_HOOKS: ServerHooks = { before: [], after: [], needed: [] }

/** What a server has none of whose routes has a form. */
export const NO_SERVER: ServerText = {
  code: '',
  modules: [],
  endpoints: [],
  hooks: NO_HOOKS,
  stays: [],
}
