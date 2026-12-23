import { BODY_LIMIT, RPC_MAX_VALUES } from '#config/defaults'
import { dropPrefetched } from '#config/prefetched'
import type { RequestContext } from '#router'
import { dataOf } from '#router/answers'
import { reportError } from '#router/codecs'
import type { Contract } from './contract.ts'
import {
  decoder,
  encode,
  fillLists,
  type Limits,
  type Message,
  message,
  serviceProto,
  TooLarge,
} from './protobuf.ts'
import type { Schema } from './schema.ts'

interface RpcOptions extends Partial<Limits> {
  /** Explicit field numbers, keyed by dotted paths, for a stable wire ABI. */
  requestTags?: Readonly<Record<string, number>>
  responseTags?: Readonly<Record<string, number>>
}

interface RpcCall {
  headers?: HeadersInit
  signal?: AbortSignal
  fetch?: (request: Request) => Promise<Response>
}

interface Descriptor extends Limits {
  path: string
  request: Message
  response: Message
}

type Reply<T> = T | Promise<T>

const grpcType = 'application/grpc'
const protoType = 'application/proto'
const jsonType = 'application/json'
const errors = {
  invalid_argument: [3, 400],
  resource_exhausted: [8, 429],
  unimplemented: [12, 501],
  internal: [13, 500],
} as const

function failure(grpc: boolean, code: keyof typeof errors): Response {
  const [status, http] = errors[code]
  if (grpc)
    return new Response(null, {
      headers: {
        'content-type': grpcType,
        'cache-control': 'no-transform',
        'grpc-status': String(status),
        'grpc-message': code,
      },
    })
  return Response.json({ code, message: code }, { status: http })
}

async function read(source: Request | Response, limit: number) {
  const reader = source.body?.getReader()
  if (!reader) return new Uint8Array()
  let bytes = new Uint8Array()
  let used = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return bytes.subarray(0, used)
      if (value.byteLength > limit - used) {
        void reader.cancel().catch(() => {})
        throw new TooLarge()
      }
      if (used + value.length > bytes.length) {
        const next = new Uint8Array(
          Math.max(used + value.length, Math.min(limit, bytes.length * 2)),
        )
        next.set(bytes)
        bytes = next
      }
      bytes.set(value, used)
      used += value.length
    }
  } finally {
    reader.releaseLock()
  }
}

function frame(payload: Uint8Array) {
  const out = new Uint8Array(payload.length + 5)
  new DataView(out.buffer).setUint32(1, payload.length)
  out.set(payload, 5)
  return out
}

function contentType(headers: Headers) {
  return headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
}

function transport<I, O>(d: Descriptor, input: Schema<I>, output: Schema<O>) {
  const decode = decoder(d.request.fields, d)
  return async (request: Request, handler: (input: I) => Reply<O>): Promise<Response> => {
    if (request.method !== 'POST')
      return new Response(null, { status: 405, headers: { allow: 'POST' } })
    const type = contentType(request.headers)
    const grpc = type === grpcType || type === 'application/grpc+proto'
    if (!grpc && type !== protoType && type !== jsonType) return new Response(null, { status: 415 })
    if (!grpc && request.headers.get('connect-protocol-version') !== '1')
      return failure(false, 'invalid_argument')
    const encoding = request.headers.get(grpc ? 'grpc-encoding' : 'content-encoding')
    if (encoding && encoding !== 'identity') return failure(grpc, 'unimplemented')
    let value: I
    try {
      const payload = await read(request, d.maxBytes + (grpc ? 5 : 0))
      if (grpc) {
        if (
          payload.length < 5 ||
          new DataView(payload.buffer, payload.byteOffset).getUint32(1) !== payload.length - 5
        )
          return failure(true, 'invalid_argument')
        if (payload[0] === 1) return failure(true, 'unimplemented')
        if (payload[0] !== 0) return failure(true, 'invalid_argument')
      }
      if (type === jsonType) {
        const parsed: unknown = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(payload),
        )
        fillLists(d.request.fields, parsed, { remaining: d.maxValues })
        value = input.parse(parsed)
        encode(d.request.fields, value, d)
      } else value = input.parse(decode(grpc ? payload.subarray(5) : payload))
    } catch (e) {
      return failure(grpc, e instanceof TooLarge ? 'resource_exhausted' : 'invalid_argument')
    }
    try {
      const result = output.parse(dataOf(await handler(value)))
      const payload = encode(d.response.fields, result, d)
      if (type === jsonType) {
        const bytes = new TextEncoder().encode(JSON.stringify(result))
        if (bytes.length > d.maxBytes) throw new TooLarge()
        return new Response(bytes, { headers: { 'content-type': jsonType } })
      }
      if (grpc)
        return new Response(frame(payload), {
          headers: {
            'content-type': grpcType,
            'cache-control': 'no-transform',
            'grpc-status': '0',
          },
        })
      return new Response(payload, { headers: { 'content-type': protoType } })
    } catch (e) {
      reportError(request, e, 'request')
      return failure(grpc, e instanceof TooLarge ? 'resource_exhausted' : 'internal')
    }
  }
}

/** Derives a unary gRPC and Connect endpoint, typed Connect caller, .proto and portable Rust descriptor from one POST contract. */
export function unaryRpc<I, O, const P extends string>(
  spec: Contract<'POST', P, undefined, undefined, Schema<I>, { 200: Schema<O> }>,
  options: RpcOptions = {},
) {
  const input = spec.body
  const output = spec.responses?.[200]
  if (spec.method !== 'POST' || !input || !output || spec.params || spec.query)
    throw new TypeError('RPC needs a POST body and a 200 response without path or query parameters')
  const { maxBytes = BODY_LIMIT, maxValues = RPC_MAX_VALUES } = options
  if (
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 1 ||
    maxBytes > 0xffffffff - 5 ||
    !Number.isSafeInteger(maxValues) ||
    maxValues < 1
  )
    throw new RangeError('Invalid RPC limits')
  const descriptor: Descriptor = {
    path: spec.path,
    maxBytes,
    maxValues,
    request: message(input.toJsonSchema(), options.requestTags),
    response: message(output.toJsonSchema(), options.responseTags),
  }
  const proto = serviceProto(spec.path, descriptor.request, descriptor.response)
  const handle = transport(descriptor, input, output)
  const decode = decoder(descriptor.response.fields, descriptor)
  return {
    proto,
    descriptor,
    handle,
    implement(handler: (ctx: RequestContext, input: I) => Reply<O>) {
      const run = (ctx: RequestContext) => handle(ctx.request, (value) => handler(ctx, value))
      return Object.assign(run, { contract: spec, openapi: spec })
    },
    async call(baseUrl: string, value: I, call: RpcCall = {}): Promise<O> {
      const headers = new Headers(call.headers)
      headers.set('content-type', protoType)
      headers.set('connect-protocol-version', '1')
      const body = encode(descriptor.request.fields, input.parse(value), descriptor)
      const request = new Request(new URL(spec.path, baseUrl), {
        method: 'POST',
        headers,
        body,
        redirect: 'error',
        ...(call.signal ? { signal: call.signal } : {}),
      })
      const response = await (call.fetch ?? fetch)(request)
      if (response.status !== 200 || contentType(response.headers) !== protoType) {
        void response.body?.cancel().catch(() => {})
        throw new Error(`Connect request failed (HTTP ${response.status})`)
      }
      const answer = output.parse(decode(await read(response, maxBytes)))
      dropPrefetched()
      return answer
    },
  }
}
