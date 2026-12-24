/**
 * `channel(contract)`: the typed contract a channel module exports as `contract`. Schemas are
 * `s.*` (JSON Schema), so the server validates every incoming message, the Rust runtime uses
 * the same schemas, and clients get the types.
 */

import { type Infer, resolveSchema, type Schema } from '#openapi'
import type { HttpError } from '#router/answers'
import type { ContractSchemas } from '#spec'
import type { ChannelModule, Conn } from './module.ts'

type Events = Record<string, Schema<unknown>>
type Rpcs = Record<string, { input: Schema<unknown>; output: Schema<unknown> }>

export interface Contract<
  C extends Events = Events,
  S extends Events = Events,
  R extends Rpcs = Rpcs,
> {
  /** Events clients send (each handled by the module's function of that name). */
  client: C
  /** Events the server sends. */
  server: S
  /** Calls with a reply (each handled by the module's function of that name). */
  rpc: R
}

export interface ChannelContract<C extends Events, S extends Events, R extends Rpcs>
  extends Contract<C, S, R> {
  readonly __channel: true
}

/** Declares a channel's messages. */
export function channel<
  C extends Events = Record<never, never>,
  S extends Events = Record<never, never>,
  R extends Rpcs = Record<never, never>,
>(contract: { client?: C; server?: S; rpc?: R }): ChannelContract<C, S, R> {
  return {
    client: (contract.client ?? {}) as C,
    server: (contract.server ?? {}) as S,
    rpc: (contract.rpc ?? {}) as R,
    __channel: true,
  }
}

/** JSON Schemas of a contract (`channels.json` for the Rust runtime). */
export type { ContractSchemas } from '#spec'

/** `sent`: also of what the server sends, for a build that compares it (`api.validateResponses`). */
export function contractSchemas(contract: Contract, sent = false): ContractSchemas {
  const calls = (part: 'input' | 'output'): Events =>
    Object.fromEntries(Object.entries(contract.rpc).map(([name, call]) => [name, call[part]]))
  const [inputs, outputs] = [calls('input'), calls('output')]
  const json = (schemas: Events) =>
    Object.fromEntries(Object.entries(schemas).map(([name, s]) => [name, s.toJsonSchema()]))
  // JSON Schema has no word for a value that may be left out altogether.
  const optional = (schemas: Events): string[] | undefined => {
    const names = Object.entries(schemas).filter(([, s]) => resolveSchema(s).optional())
    return names.length > 0 ? names.map(([name]) => name) : undefined
  }
  const [clientOptional, rpcOptional] = [optional(contract.client), optional(inputs)]
  const [eventsOptional, repliesOptional] = [optional(contract.server), optional(outputs)]
  return {
    client: json(contract.client),
    rpc: json(inputs),
    ...(clientOptional ? { clientOptional } : {}),
    ...(rpcOptional ? { rpcOptional } : {}),
    ...(sent
      ? {
          sent: {
            events: json(contract.server),
            replies: json(outputs),
            ...(eventsOptional ? { eventsOptional } : {}),
            ...(repliesOptional ? { repliesOptional } : {}),
          },
        }
      : {}),
  }
}

/** Whether `name` is an export of a channel module that takes no messages. */
export const isReserved = (name: string): boolean =>
  name === 'join' || name === 'leave' || name === 'contract'

/** What the contract of a channel module names and the module has no function for: whoever sends it gets a 404. */
export function unhandled(mod: ChannelModule): string[] {
  const names = [
    ...Object.keys(mod.contract?.client ?? {}),
    ...Object.keys(mod.contract?.rpc ?? {}),
  ]
  return names.filter((name) => isReserved(name) || typeof mod[name] !== 'function')
}

/* Types for `connect()`. */
export type ClientEvents<T> = T extends Contract<infer C> ? { [K in keyof C]: Infer<C[K]> } : never
export type ServerEvents<T> =
  T extends Contract<Events, infer S> ? { [K in keyof S]: Infer<S[K]> } : never
export type RpcCalls<T> =
  T extends Contract<Events, Events, infer R>
    ? { [K in keyof R]: (...input: Sent<Infer<R[K]['input']>>) => Promise<Infer<R[K]['output']>> }
    : never
/** What goes along with an event or a call: data that may be `undefined` may be left out. */
export type Sent<T> = undefined extends T ? [data?: T] : [data: T]

/** Data that is sent. It becomes JSON, so its lists may be `readonly`. */
export type Given<T> = T extends object ? { readonly [K in keyof T]: Given<T[K]> } : T

/** What a call's function gives. Nothing at all reaches the client as `null`. */
type Reply<T> = Given<T> | HttpError | (null extends T ? void : never)
type Handlers<T> =
  T extends Contract<infer C, Events, infer R>
    ? { [K in keyof C]: (conn: Conn<T>, data: Infer<C[K]>) => unknown } & {
        [K in keyof R]: (
          conn: Conn<T>,
          input: Infer<R[K]['input']>,
        ) => Reply<Infer<R[K]['output']>> | Promise<Reply<Infer<R[K]['output']>>>
      }
    : unknown

/**
 * What the channel module `M` exports for its `contract`: a function for each event of `client` and each call of
 * `rpc`, which takes their data and gives the call's `output`. `fyrqo sync` writes the comparison down for every
 * channel of the app (`.fyrqo/types/channels.ts`).
 */
export type ChannelFunctions<M> = Pick<
  ChannelModule,
  'before' | 'join' | 'leave' | 'rateLimit' | 'connections'
> &
  (M extends { contract: infer T } ? Handlers<T> : unknown)
