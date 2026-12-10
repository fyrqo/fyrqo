import { s } from 'fyrqo/openapi'
import { channel } from 'fyrqo/realtime'

export const contract = channel({
  client: { send: s.object({ text: s.string() }) },
  server: { message: s.object({ from: s.string(), text: s.string() }) },
})
