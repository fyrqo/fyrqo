/**
 * What the program tells of a request whose handler is JavaScript. `crates/fyrqo/src/beside/head.rs` writes it, in the
 * same order.
 */
import { isRecord } from '#config/guards'
import type { Params, SessionValues } from '#router'
import type { Reader } from './beside-values.ts'

const ENDPOINT = 1
const BODY = 2
const READ = 4
const CODECS = 8

/** A value of `ctx.locals` or of a plugin that is no plain data: what it is there. */
export class Lost {
  readonly what: string
  constructor(what: string) {
    this.what = what
  }
}

/** The session of the program: `State::told` in `crates/fyrqo/src/session/given.rs`. */
export interface SessionTold {
  id: string
  isNew: boolean
  data: SessionValues
  /** When it last got a new id, in seconds. */
  signedIn: number | undefined
  /** It came without an owner. */
  alone: boolean
}

export interface Head {
  id: string
  /** It answers the request itself, rather than give data. */
  endpoint: boolean
  /** The request's body: none, still to read, or read before. */
  body: 'none' | 'unread' | 'read'
  /** The app has `codecs`, which write the data that an endpoint returns. */
  codecs: boolean
  method: string
  url: string
  /** The address as the visitor sent it. */
  asked: string
  path: string
  locale: string
  requestId: string
  headers: Headers
  params: Params
  search: Record<string, unknown>
  route: Record<string, unknown>
  nonce: string | undefined
  /** The `Set-Cookie` values that hooks have made. */
  cookies: string[]
  address: string | undefined
  /** `platform.trace`, as `#config/trace` has it. */
  trace: Record<string, unknown> | undefined
  tls: unknown
  /** Without one: why, or nothing when the app has no sessions. */
  session: SessionTold | string | undefined
  /** The SQL that each database speaks, by its name; the app's own is ''. */
  dialects: Record<string, unknown>
  channels: string[]
  locals: Map<string, unknown>
  derived: Map<string, unknown>
  /** The validated input of `route()`. */
  input: unknown
}

const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {})
const recordOr = (value: unknown): Record<string, unknown> | undefined =>
  isRecord(value) ? value : undefined
const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)
const texts = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v) => typeof v === 'string') : []

const paramsOf = (value: unknown): Params => {
  const all: Params = {}
  for (const [name, param] of Object.entries(record(value)))
    if (typeof param === 'string') all[name] = param
  return all
}

/** The session in a value of the program's. */
export function sessionTold(value: unknown): SessionTold | undefined {
  if (!isRecord(value)) return undefined
  return {
    id: text(value.id) ?? '',
    isNew: value.isNew === true,
    data: record(value.data),
    signedIn: typeof value.signedIn === 'number' ? value.signedIn : undefined,
    alone: value.alone === true,
  }
}

function headers(reader: Reader): Headers {
  const all = new Headers()
  for (let left = reader.length(); left > 0; left--) {
    const name = reader.text()
    all.append(name, reader.text())
  }
  return all
}

function values(reader: Reader): Map<string, unknown> {
  const all = new Map<string, unknown>()
  for (let left = reader.length(); left > 0; left--) {
    const name = reader.text()
    all.set(name, reader.byte() === 1 ? reader.value() : new Lost(reader.text()))
  }
  return all
}

/** Reads the first frame of a call. */
export function readHead(reader: Reader): Head {
  const id = reader.text()
  const bits = reader.byte()
  const has = (bit: number): boolean => (bits & bit) !== 0
  // The fields are read in the order they stand here.
  return {
    id,
    endpoint: has(ENDPOINT),
    body: has(BODY) ? 'unread' : has(READ) ? 'read' : 'none',
    codecs: has(CODECS),
    method: reader.text(),
    url: reader.text(),
    asked: reader.text(),
    path: reader.text(),
    locale: reader.text(),
    requestId: reader.text(),
    headers: headers(reader),
    params: paramsOf(reader.value()),
    search: record(reader.value()),
    route: record(reader.value()),
    nonce: text(reader.value()),
    cookies: texts(reader.value()),
    address: text(reader.value()),
    trace: recordOr(reader.value()),
    tls: reader.value(),
    session: sessionOr(reader.value()),
    dialects: record(reader.value()),
    channels: texts(reader.value()),
    locals: values(reader),
    derived: values(reader),
    input: reader.value(),
  }
}

const sessionOr = (value: unknown): Head['session'] => text(value) ?? sessionTold(value)
