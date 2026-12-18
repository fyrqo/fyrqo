import { json } from 'fyrqo/server'

export function GET() {
  return json({ ready: true })
}
