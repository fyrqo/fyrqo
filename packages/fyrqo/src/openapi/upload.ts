import { record } from '#config/guards'
import { mediaType } from '#config/http'

interface FileRules {
  maxBytes?: number
  types?: readonly string[]
}

/** The portable extension keeps limits in the operation contract, separate from the server's overall body cap. */
export function fileRules({ maxBytes, types }: FileRules): FileRules {
  if (maxBytes !== undefined && (!Number.isSafeInteger(maxBytes) || maxBytes < 0))
    throw new TypeError('s.file maxBytes must be a non-negative safe integer')
  if (
    types &&
    (!types.length || types.some((type) => !/^[\w!#$&^.+-]+\/[\w!#$&^.+-]+$/.test(type)))
  )
    throw new TypeError('s.file types must be a non-empty list of exact media types')
  return {
    ...(maxBytes !== undefined && { maxBytes }),
    ...(types && { types: [...new Set(types.map((t) => t.toLowerCase()))] }),
  }
}

type Json = Record<string, unknown>
export function uploads(schema: Json | undefined): Map<string, Json> | undefined {
  let files: Map<string, Json> | undefined
  for (const [key, prop] of Object.entries(record(schema?.properties) ?? {})) {
    const file = record(record(prop)?.['x-fyrqo-file'])
    if (file) {
      files ??= new Map()
      files.set(key, file)
    }
  }
  return files
}

/** Check each incoming piece and the complete File passed to a schema, including values supplied by codecs. */
export function uploadIssue(rules: Json, size: number, type: string): string | undefined {
  if (
    Array.isArray(rules.types) &&
    !rules.types.includes(type) &&
    !rules.types.includes(mediaType(type))
  )
    return `Expected file type ${rules.types.join(' or ')}`
  if (typeof rules.maxBytes === 'number' && size > rules.maxBytes)
    return `At most ${rules.maxBytes} bytes`
  return undefined
}

export function checkFile(
  rules: Json,
  value: unknown,
  path: string,
  issues: { push(issue: { path: string; message: string }): unknown },
  nullable: boolean,
): unknown {
  if (value === null && nullable) return value
  const message =
    typeof File !== 'undefined' && value instanceof File
      ? uploadIssue(rules, value.size, value.type)
      : 'Expected file'
  if (message) issues.push({ path, message })
  return value
}
