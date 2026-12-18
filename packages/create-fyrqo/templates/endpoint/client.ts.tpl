import { createClient } from 'fyrqo/client'
import type { GETContract } from '{{contract}}'

// Only the method and path ship to the browser. The contract checks both.
const get: typeof GETContract = { method: 'GET', path: '{{id}}' }

export function greeting(baseUrl: string, transport?: typeof fetch) {
  return createClient({ baseUrl, ...(transport ? { fetch: transport } : {}) }).call(get)
}
