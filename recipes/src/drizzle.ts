import { toJsonSchema } from '@valibot/to-json-schema'
import { sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { createInsertSchema as withTypeBox } from 'drizzle-typebox'
import { createInsertSchema as withValibot } from 'drizzle-valibot'
import { createInsertSchema as withZod } from 'drizzle-zod'
import type { GenericSchema } from 'valibot'

// Compare the same writable columns with three alternatives. Pick one in an app.
const notes = sqliteTable('notes', { title: text('title').notNull() })
export const zod = withZod(notes)
export const valibot = withValibot(notes)
export const typebox = withTypeBox(notes)

// The config and server bundle load distinct instances of the same module.
function isValibot(value: unknown): value is GenericSchema {
  if (!value || typeof value !== 'object' || !('~standard' in value)) return false
  const standard = value['~standard']
  return (
    typeof standard === 'object' &&
    standard !== null &&
    'vendor' in standard &&
    standard.vendor === 'valibot' &&
    'kind' in value &&
    value.kind === 'schema' &&
    'async' in value &&
    value.async === false
  )
}

export function convert(schema: unknown) {
  if (isValibot(schema)) return { ...toJsonSchema(schema) }
  return undefined
}
