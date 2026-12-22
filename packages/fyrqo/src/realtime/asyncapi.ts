import type { JsonSchema, Schema } from '#openapi'
import type { Contract } from './channel.ts'
import { CHANNEL_PREFIX } from './protocol.ts'

interface Reference {
  $ref: string
}

interface Message {
  name: string
  payload: JsonSchema
  correlationId?: { location: string }
}

interface Operation {
  action: 'receive' | 'send'
  channel: Reference
  messages: Reference[]
  reply?: { channel: Reference; messages: Reference[] }
}

/** An AsyncAPI 3 description of the application messages on selected channels, from the server's perspective. */
export interface AsyncApiDocument {
  asyncapi: '3.0.0'
  info: { title: string; version: string; description?: string }
  defaultContentType: 'application/json'
  channels: Record<string, { address: string; messages: Record<string, Message> }>
  operations: Record<string, Operation>
}

// Keys stay stable when adding contracts. Escape separators, underscores and JSON Pointer syntax.
function key(value: string): string {
  return value.replace(/[^a-zA-Z0-9-]/gu, (ch) => `_${ch.codePointAt(0)?.toString(16)}_`)
}

function entries<T>(items: Record<string, T>): [string, T][] {
  return Object.entries(items).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
}

function frame(properties: Record<string, JsonSchema>, optionalData = false): JsonSchema {
  return {
    type: 'object',
    properties,
    required: Object.keys(properties).filter((name) => !optionalData || name !== 'd'),
  }
}

/** Build AsyncAPI 3 from channel contracts. Only listed channels appear. No files or endpoints are created. */
export function asyncapiDocument(
  contracts: Readonly<Record<string, Contract>>,
  info: AsyncApiDocument['info'],
): AsyncApiDocument {
  const channels: AsyncApiDocument['channels'] = {}
  const operations: AsyncApiDocument['operations'] = {}
  for (const [name, contract] of entries(contracts)) {
    if (!name || name === '.' || name === '..') throw new RangeError('Invalid channel name')
    const id = `channel.${key(name)}`
    const channel = { $ref: `#/channels/${id}` }
    const messages: Record<string, Message> = {}
    channels[id] = { address: CHANNEL_PREFIX + encodeURIComponent(name), messages }
    const message = (label: string, payload: JsonSchema, correlated = false): Reference => {
      messages[label] = {
        name: label,
        payload,
        ...(correlated ? { correlationId: { location: '$message.payload#/id' } } : {}),
      }
      return { $ref: `${channel.$ref}/messages/${label}` }
    }

    const events = (action: Operation['action'], schemas: Record<string, Schema<unknown>>) => {
      for (const [event, schema] of entries(schemas)) {
        const label = `${action}.${key(event)}`
        const payload = frame(
          { t: { const: 'emit' }, e: { const: event }, d: schema.toJsonSchema() },
          action === 'receive' && schema.isOptional,
        )
        operations[`${id}.${label}`] = { action, channel, messages: [message(label, payload)] }
      }
    }
    events('receive', contract.client)
    events('send', contract.server)

    const rpc = entries(contract.rpc)
    if (!rpc.length) continue
    const number = { type: 'integer' }
    const error = message(
      'rpc.error',
      frame({ t: { const: 'error' }, id: number, problem: { type: 'object' } }),
      true,
    )
    for (const [method, { input, output }] of rpc) {
      const label = `rpc.call.${key(method)}`
      const request = frame(
        { t: { const: 'rpc' }, id: number, m: { const: method }, d: input.toJsonSchema() },
        input.isOptional,
      )
      const response = frame({ t: { const: 'rpc' }, id: number, d: output.toJsonSchema() })
      const success = message(`rpc.result.${key(method)}`, response, true)
      operations[`${id}.${label}`] = {
        action: 'receive',
        channel,
        messages: [message(label, request, true)],
        reply: { channel, messages: [success, error] },
      }
    }
  }
  return { asyncapi: '3.0.0', info, defaultContentType: 'application/json', channels, operations }
}
