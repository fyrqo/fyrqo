import { createClient, type Services } from 'fyrqo/client'

export function greeting(baseUrl: string) {
  return createClient<Services['api']>({ baseUrl }).get('{{id}}')
}
