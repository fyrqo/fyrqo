/**
 * Response validation (RFC 0019 §5): an endpoint's answer is checked against the schema its `responses` declare for
 * the status. On in `fyrqo dev` and tests, and where `api.validateResponses` turns it on: only then does the
 * generated server entry hand `checkResponse` to the handler, so a build without it carries none of this. The Rust
 * runtime does the same (`fyrqo::schema::check_response`) and answers with the same bytes.
 */
import { problem, responseSpec } from './route.ts'
import { resolveSchema } from './source.ts'
import type { Issue } from './validate.ts'

/** `application/json` and the `+json` types (`application/problem+json`): the bodies that are checked. */
export function isJsonType(contentType: string | null): boolean {
  const type = (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
  return type === 'application/json' || (type.startsWith('application/') && type.endsWith('+json'))
}

/** A body that isn't JSON. */
const INVALID = Symbol('invalid')

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

/** What a handler's `responses` declare: a schema by its status or `default`. */
function responsesOf(handler: unknown): Record<string, unknown> | undefined {
  const spec: unknown = typeof handler === 'function' ? Reflect.get(handler, 'openapi') : undefined
  const responses: unknown = isObject(spec) ? spec.responses : undefined
  return isObject(responses) ? responses : undefined
}

/** Whether an answer of `handler` has a schema that is no JSON Schema: only the library of it can check one. */
export const answersByLibrary = (handler: unknown): boolean =>
  Object.values(responsesOf(handler) ?? {}).some((entry) => {
    const schema = isObject(entry) ? responseSpec(entry).schema : undefined
    return isObject(schema) && resolveSchema(schema).json === undefined
  })

/** The schema a handler's `responses` declare for `status` (else for `default`), when it has one. */
function declared(handler: unknown, status: number): Record<string, unknown> | undefined {
  const responses = responsesOf(handler)
  if (!responses) return undefined
  // A declared status is checked against its own entry only; `default` covers the others.
  const entry = Object.hasOwn(responses, status) ? responses[status] : responses.default
  if (!isObject(entry)) return undefined
  const { schema } = responseSpec(entry)
  return isObject(schema) ? schema : undefined
}

/** The problem detail of a response that breaks its schema; one text on both runtimes. */
export const responseMismatch = (operation: string, status: number): string =>
  `The ${status} response of ${operation} does not match its schema.`

/**
 * Checks `response` against the schema the endpoint `handler` declares for its status. A JSON body that doesn't
 * match becomes a 500 problem naming the operation (`GET /api/users/[id]`), with each field that is wrong in
 * `errors`, and is logged; any other answer is returned as it is.
 */
export async function checkResponse(
  handler: unknown,
  operation: string,
  response: Response,
): Promise<Response> {
  const schema = declared(handler, response.status)
  if (!schema || !isJsonType(response.headers.get('content-type'))) return response
  let value: unknown
  try {
    value = JSON.parse(await response.clone().text())
  } catch {
    // Not JSON, or a body that can't be read: the same issue on both runtimes.
    value = INVALID
  }
  const issues: Issue[] =
    value === INVALID
      ? [{ path: '', message: 'Invalid JSON' }]
      : (await resolveSchema(schema).check(value, '', false)).issues
  if (issues.length === 0) return response
  const detail = responseMismatch(operation, response.status)
  console.error(
    `[fyrqo] ${detail}\n${issues.map((i) => `  ${i.path || '/'}: ${i.message}`).join('\n')}`,
  )
  return problem(500, { detail, errors: issues })
}
