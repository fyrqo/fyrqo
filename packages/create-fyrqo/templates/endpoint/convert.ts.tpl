import { toJsonSchema } from '@valibot/to-json-schema'
import type { GenericSchema } from 'valibot'

function isValibot(value: unknown): value is GenericSchema {
  if (!value || typeof value !== 'object' || !('~standard' in value)) return false
  const standard = value['~standard']
  return typeof standard === 'object' && standard !== null && 'vendor' in standard &&
    standard.vendor === 'valibot' && 'async' in value && value.async === false
}

export function convert(schema: unknown) {
  return isValibot(schema) ? { ...toJsonSchema(schema) } : undefined
}
