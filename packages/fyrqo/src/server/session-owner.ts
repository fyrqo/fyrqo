/**
 * Whose a session is (RFC 0045 §2). `ctx.session.regenerate({ owner })` writes the owner into the session's cookie,
 * and the owner's mark of that moment. `ctx.kv` holds the mark under `fyrqo:session-owner:<owner>`. To end all
 * sessions of a person is to write a new mark: a session with another one is as if there were none. No mark there means
 * that nothing was ended for as long as a session can live. The Rust runtime uses the same keys (`session/owner.rs`).
 */
import { SESSION_MAX_AGE } from '#config/defaults'
import {
  SESSION_CLOCK_SKEW,
  SESSION_OWNER_LENGTH,
  SESSION_OWNER_PREFIX,
} from '#config/defaults-sessions'
import { base64url } from '#config/text'
import { inMemory, type KvStore, paced } from '#data'
import type { Session } from '#router'

/** What `ctx.kv` must be able to do here. */
type Marks = Pick<KvStore, 'get' | 'set'>
type RegenerateOptions = NonNullable<Parameters<Session['regenerate']>[0]>

/** The owner in a session's cookie, and the mark the owner had when the session became theirs. */
export interface Whose {
  o?: string
  m?: string | undefined
}

/** 128 random bits. */
export const newId = (): string => base64url(crypto.getRandomValues(new Uint8Array(16)))

/** An owner as the app gives one. An id that is missing by mistake must not make a session that nobody can end. */
function checked(owner: unknown): string {
  if (typeof owner === 'string' && owner) {
    const { length } = new TextEncoder().encode(owner)
    if (length <= SESSION_OWNER_LENGTH) return owner
  }
  throw new TypeError(
    `[fyrqo] ctx.session: \`owner\` is a text of 1 to ${SESSION_OWNER_LENGTH} bytes, such as the user's id`,
  )
}

/** `op` of `ctx.kv`, with a failure said as one: the request fails, an ended session is never taken for a live one. */
async function guarded<T>(op: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (cause) {
    throw new Error(`[fyrqo] the sessions of an owner: ctx.kv.${op} failed`, { cause })
  }
}

const FORGETS =
  "[fyrqo] ctx.session: which sessions were ended is kept in ctx.kv, and that is in memory here: a restart would bring ended sessions back, and other workers would not know. Set a stored driver (`data.kv` in fyrqo.config.ts), or keep the sessions in ctx.kv too (`sessions({ store: 'kv' })`)."

let toldForgets = false

/** The owners' marks in the `ctx.kv` of one app. */
export class Owners {
  readonly #kv: () => Marks
  readonly #maxAge: number
  readonly #dev: boolean
  /** The sessions outlive what is in memory: they are in the cookie, or in a store of the app's own. */
  readonly #outlive: boolean
  constructor(
    kv: () => Marks,
    { maxAge = SESSION_MAX_AGE, dev = false, outlive = false }: OwnersOptions = {},
  ) {
    this.#kv = kv
    this.#maxAge = maxAge
    this.#dev = dev
    this.#outlive = outlive
  }

  get maxAge(): number {
    return this.#maxAge
  }

  /** Whether `kv` is the store of these. */
  in(kv: Marks): boolean {
    return this.#kv() === kv
  }

  /** Whether `ctx.kv` would forget which sessions ended, while these live on. */
  #forgets(): boolean {
    return this.#outlive && inMemory(this.#kv())
  }

  /** Refuses where the marks would be forgotten. In development, where a restart ends nothing for good, it says so. */
  #check(): void {
    if (!this.#forgets()) return
    if (!this.#dev) throw new Error(FORGETS)
    if (!toldForgets) console.warn(`${FORGETS} Outside development this is an error.`)
    toldForgets = true
  }

  #read(owner: string): Promise<unknown> {
    return guarded('get', () => this.#kv().get<unknown>(SESSION_OWNER_PREFIX + owner))
  }

  /** The mark that a session gets which becomes the owner's now. */
  async mark(owner: string): Promise<string | undefined> {
    this.#check()
    const mark = await this.#read(owner)
    return typeof mark === 'string' ? mark : undefined
  }

  /** Whether a session with this mark is still one: nothing was ended since it became the owner's. */
  async holds({ o: owner, m: mark }: Whose): Promise<boolean> {
    if (owner === undefined) return true
    if (!this.#dev && this.#forgets()) return false
    const now = (await this.#read(owner)) ?? undefined
    return now === undefined || now === mark
  }

  /** Ends all sessions of `owner`. Gives the new mark, for the one that stays. */
  async end(owner: string): Promise<string> {
    this.#check()
    const mark = newId()
    // As long as a session can live that is there now, by the clock of any server.
    const options = { ttl: Math.max(1, this.#maxAge) + SESSION_CLOCK_SKEW }
    const write = () => this.#kv().set(SESSION_OWNER_PREFIX + owner, mark, options)
    await guarded('set', () => paced(write))
    return mark
  }
}

interface OwnersOptions {
  maxAge?: number
  dev?: boolean
  outlive?: boolean
}

/** The owners of each app of this process that has sessions: `endSessions` finds them by their `ctx.kv`. */
const homes = new Set<Owners>()

/** The owners of an app with sessions. `kv` is asked when it is needed: a driver may wait for the host's bindings. */
export function ownersOf(kv: () => Marks, options: OwnersOptions): Owners {
  const owners = new Owners(kv, options)
  homes.add(owners)
  return owners
}

/** The stores of a program that ends sessions itself, by their `ctx.kv`: how it is asked. */
const programs = new WeakMap<object, (owner: string) => Promise<unknown>>()

/** Has `endSessions` ask `end` for contexts with this `ctx.kv`: a route beside a Rust server. */
export function endsWith(kv: object, end: (owner: string) => Promise<unknown>): void {
  programs.set(kv, end)
}

/**
 * Ends all sessions of `owner`, as `regenerate({ owner })` named them, on every device: their next request has none. It
 * works wherever there is a `ctx.kv`: in an action, a webhook, a job. `ctx.session.regenerate({ others: 'end' })` keeps
 * the visitor's own.
 */
export async function endSessions(
  ctx: { readonly kv: Pick<KvStore, 'get' | 'set'> },
  owner: string,
): Promise<void> {
  const whose = checked(owner)
  const { kv } = ctx
  const program = programs.get(kv)
  if (program) {
    await program(whose)
    return
  }
  const home = [...homes].find((owners) => owners.in(kv))
  // A `ctx.kv` of no app here (a test's): kept for the longest that a session of this process can live.
  const maxAge = Math.max(SESSION_MAX_AGE, ...[...homes].map((owners) => owners.maxAge))
  await (home ?? new Owners(() => kv, { maxAge })).end(whose)
}

/** Whose the session of one request is, and what the request makes of that. */
export class Claim {
  readonly #owners: Owners | undefined
  /** The request came with a session. */
  readonly #known: boolean
  #whose: Whose
  /** The last owner, whom `destroy()` leaves to `destroy({ everywhere: true })`. */
  #last: string | undefined
  /** The owner whose sessions end when the answer is written. */
  #ending: string | undefined
  constructor(owners: Owners | undefined, whose: Whose | null) {
    this.#owners = owners
    this.#known = whose !== null
    this.#whose = whose?.o === undefined ? {} : { o: whose.o, m: whose.m }
    this.#last = whose?.o
  }

  #home(): Owners {
    if (!this.#owners) throw new Error('[fyrqo] ctx.session: `owner` needs ctx.kv')
    return this.#owners
  }

  /** What `regenerate(options)` writes into the cookie. It throws before anything of the session has changed. */
  async renew(options: RegenerateOptions): Promise<Whose> {
    const given = Object.hasOwn(options, 'owner') ? checked(options.owner) : undefined
    if (options.others !== undefined && options.others !== 'end')
      throw new TypeError("[fyrqo] ctx.session.regenerate: `others` is 'end'")
    if (given === undefined && !options.others) return this.#whose
    const owner = given ?? this.#whose.o
    if (owner === undefined) throw new Error(NO_OWNER)
    const owners = this.#home()
    await this.settle()
    // Else a session that was ended a moment ago would end the others, or stay with its data under the new mark.
    if (await this.overtaken())
      throw new Error('[fyrqo] ctx.session.regenerate: another request ended this session')
    const mark = options.others ? await owners.end(owner) : await owners.mark(owner)
    this.#whose = { o: owner, m: mark }
    this.#last = owner
    return this.#whose
  }

  /** `destroy()`: nobody's from here on. `everywhere`: the owner's other sessions end too. */
  drop(everywhere: boolean | undefined): void {
    if (everywhere) {
      // A visitor who came without a session, or whose was ended already, has nothing to end.
      if (this.#last === undefined && this.#known) throw new Error(NO_OWNER)
      this.#ending = this.#last
    }
    this.#whose = {}
  }

  /** Something waits for `settle`. */
  get ending(): boolean {
    return this.#ending !== undefined
  }

  /** Ends the sessions of `destroy({ everywhere: true })`. */
  async settle(): Promise<void> {
    if (this.#ending === undefined) return
    await this.#home().end(this.#ending)
    this.#ending = undefined
  }

  get owned(): boolean {
    return this.#whose.o !== undefined
  }

  /** Whether another request has ended the session since this one read it. */
  async overtaken(): Promise<boolean> {
    return this.owned && !(await this.#home().holds(this.#whose))
  }
}

export const NO_OWNER =
  '[fyrqo] ctx.session: this session has no owner, so nobody knows the others. Name the owner at the sign-in: `await ctx.session.regenerate({ owner: user.id })`.'
