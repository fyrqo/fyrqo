/** What a server in Duoryn is compiled from, and what comes out: `duorynServer()` in `module.ts` makes the one of the other. */

import type { EnvOptions } from '../env.ts'
import type { BoundObject } from '../rust/typed-bound.ts'
import type { PortableError } from '../targets/errors.ts'
import type { Type } from '../targets/types.ts'
import type { DuoFunction, InputPart } from './endpoint.ts'
import type { GivenConstant } from './given.ts'
import type { HookList } from './hooks.ts'
import type { Images } from './links.ts'
import type { PageFile } from './page-part.ts'
import type { Speech } from './speech.ts'
import type { SchemasOf } from './unit.ts'

/** A function of a `.duo` file that endpoints may call. */
export interface DuoCallable extends DuoFunction {
  /** The import and the name in it: `duo:lib/primes`, `primes`. */
  readonly from: string
  readonly exported: string
}

/** A file of the app with hooks of its own, and which. */
export interface HookFile {
  readonly file: string
  readonly text: string
  readonly lists: readonly HookList[]
  /** They are those of one method: `export const GET = route({ before, after }, …)`. */
  readonly method?: string | undefined
}

/** The packages whose objects the program can call itself (RFC 0051). */
export interface Natives {
  /** What the app imports as `imported` from `source`. */
  taken(source: string, imported: string): BoundObject | undefined
  /** The name of the function that calls each package's own. */
  readonly calls: ReadonlyMap<string, string>
}

/** Where they come from. */
export interface NativeSource {
  /** The modules of `bindings` by the names in `ctx.platform.env`: a package, or an absolute file of the app. */
  readonly env: ReadonlyMap<string, string>
  /** The text of such a file. */
  text(file: string): string
  /** Compiles the forms of those of these packages that have one. */
  open(packages: readonly string[]): Promise<Natives>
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
  /** An event of `ctx.audit()` is a line in the log: the app has no `audit` of its own, and no traces. */
  readonly audits?: boolean | undefined
  /** The app hears of errors (`handleError`): the JavaScript answers the request again and tells it. */
  readonly told?: boolean | undefined
  /** The app's JavaScript runs beside the program, and may tell it what constants are (`given.ts`). */
  readonly gives?: boolean | undefined
  readonly schemas?: SchemasOf | undefined
  /** How `import.meta.env` is read, whose values are part of the build. */
  readonly env?: EnvOptions | undefined
  /** `ctx.locale` of every request, in an app with one language. */
  readonly lang?: string | undefined
  /** The languages of the app and all that it says in them. */
  readonly speech?: Speech | undefined
  /** The images that the build knows. */
  readonly images?: Images | undefined
  /** The names of the reader preferences that the app declares. */
  readonly preferences?: readonly string[] | undefined
  /** The objects of packages that the app calls. */
  readonly natives?: NativeSource | undefined
  /** What draws the pages beside the program can take over behind the action of one. */
  readonly actions?: boolean | undefined
  /** The app has sessions, which the program can read. */
  readonly session?: boolean
  /** The app's `src/hooks.ts`. */
  readonly hooks?: HookFile | undefined
  /** What a request is asked on its way to a route, by the route's file: that of its layouts, the outermost first, and its own. */
  readonly asked?: ReadonlyMap<string, readonly HookFile[]> | undefined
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
  /** It reads the form that was sent. */
  readonly forms?: boolean
  /** It is the action of the page in the file. */
  readonly action?: boolean
  /** It is the page behind its action, which takes what that gave. */
  readonly after?: boolean
  /** Of a page, whose function gives a `Shown`: the functions of its layouts, the outermost first. */
  readonly layouts?: readonly string[]
  /** What its layouts and its own file have around it. */
  readonly hooks?: RouteHooks | undefined
  /** What its own `route({ before, after })` has around it, behind the checks of its input. */
  readonly own?: MethodHooks | undefined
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
  /** What the JavaScript has to say: each by its place in the list. */
  readonly given: readonly GivenConstant[]
  /** The functions of the app's hooks. */
  readonly hooks: ServerHooks
  /** The places where the program leaves a request to the JavaScript, and why. */
  readonly losses: readonly PortableError[]
  /** Why the endpoints of the other files have no form. */
  readonly stays: readonly PortableError[]
  /** Why the page behind an action has no form where the page itself may have one. */
  readonly drawn?: readonly PortableError[]
  /** Why a hook on the way to a route has no form, and with it the route, by the route's file. */
  readonly closed?: ReadonlyMap<string, PortableError>
  /** Why a hook has no form, and with it no endpoint. */
  readonly around?: readonly PortableError[]
}

/** The function of a hook that runs after a route. */
export interface AfterHook {
  readonly name: string
  /** It gives a `Result`. */
  readonly throws: boolean
}

/** The functions of the hooks of one method, in the order of their lists. */
export interface MethodHooks {
  readonly before: readonly { readonly name: string; readonly inputs: readonly EndpointInput[] }[]
  readonly after: readonly AfterHook[]
  /** As in `ServerHooks`. */
  readonly needed: readonly string[]
}

/** The functions of the hooks around one route, from the outside in. */
export interface RouteHooks {
  readonly before: readonly { readonly name: string; readonly guard: boolean }[]
  readonly after: readonly AfterHook[]
  /** As in `ServerHooks`. */
  readonly needed: readonly string[]
}

/** The functions of the hooks that run around each route, in the order of their lists. */
export interface ServerHooks {
  /** Some hook of the app or of a route may add to `ctx.locals`: the functions of the routes take them. */
  readonly locals: boolean
  readonly before: readonly string[]
  readonly after: readonly AfterHook[]
  /** What stands before `resolve()` in `handle`, around all of the others, and what stands behind it. */
  readonly handle?: string | undefined
  readonly handled?: AfterHook | undefined
  /** The fields of `ctx.locals` that `after` reads, by their name in Duoryn: without one, the JavaScript answers. */
  readonly needed: readonly string[]
}

export const NO_HOOKS: ServerHooks = { locals: false, before: [], after: [], needed: [] }

/** What a server has none of whose routes has a form. */
export const NO_SERVER: ServerText = {
  code: '',
  modules: [],
  endpoints: [],
  given: [],
  hooks: NO_HOOKS,
  losses: [],
  stays: [],
}
