/**
 * `channel(contract)`: the typed contract a channel module exports as `contract`. Schemas are
 * `s.*` (JSON Schema), so the server validates every incoming message, the Rust runtime uses
 * the same schemas, and clients get the types.
 */

import { type Infer, resolveSchema, type Schema } from '#openapi'
import type { ContractSchemas } from '#spec'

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

export function contractSchemas(contract: Contract): ContractSchemas {
  const inputs = Object.fromEntries(
    Object.entries(contract.rpc).map(([name, call]) => [name, call.input]),
  )
  const json = (schemas: Events) =>
    Object.fromEntries(Object.entries(schemas).map(([name, s]) => [name, s.toJsonSchema()]))
  // JSON Schema has no word for a value that may be left out altogether.
  const optional = (schemas: Events): string[] | undefined => {
    const names = Object.entries(schemas).filter(([, s]) => resolveSchema(s).optional())
    return names.length > 0 ? names.map(([name]) => name) : undefined
  }
  const [clientOptional, rpcOptional] = [optional(contract.client), optional(inputs)]
  return {
    client: json(contract.client),
    rpc: json(inputs),
    ...(clientOptional ? { clientOptional } : {}),
    ...(rpcOptional ? { rpcOptional } : {}),
  }
}

/* Types for `connect()`. */
export type ClientEvents<T> = T extends Contract<infer C> ? { [K in keyof C]: Infer<C[K]> } : never
export type ServerEvents<T> =
  T extends Contract<Events, infer S> ? { [K in keyof S]: Infer<S[K]> } : never
export type RpcCalls<T> =
  T extends Contract<Events, Events, infer R>
    ? { [K in keyof R]: (input: Infer<R[K]['input']>) => Promise<Infer<R[K]['output']>> }
    : never
