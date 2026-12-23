import { json } from 'fyrqo/server'
import { live } from '../../../live.ts'

/** What the app itself opened for visitors who are still there. */
export function GET() {
  return json({ live: live(0) })
}
