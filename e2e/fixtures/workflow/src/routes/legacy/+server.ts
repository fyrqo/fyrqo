import { redirect } from 'fyrqo/server'

/** An address that moved: record 2 lives elsewhere now. */
export function GET() {
  return redirect('/records/2')
}
