// All sessions of a person (RFC 0045), on both runtimes: examples/rust-app's `/api/session`, asked the same by the same
// people on three devices.
import { masked, sameCookieShapes } from './parity-cookies.ts'

type Ask = (path: string, init: RequestInit) => Promise<Response>
interface Answer {
  status: number
  body: string
  cookies: string[]
}

/** Device, method, path and what the session holds after it: `phone` and `laptop` are Ann's. */
const STEPS: [device: string, method: string, query: string, status: number][] = [
  ['phone', 'POST', '?user=ann', 200],
  ['laptop', 'POST', '?user=ann', 200],
  ['desk', 'POST', '?user=bob', 200],
  // A new password on the phone: the laptop's session has ended, Bob's has not.
  ['phone', 'PUT', '', 200],
  ['phone', 'GET', '', 200],
  ['laptop', 'GET', '', 200],
  ['laptop', 'PUT', '', 401],
  ['desk', 'GET', '', 200],
  // Signed out on every device.
  ['laptop', 'POST', '?user=ann', 200],
  ['phone', 'DELETE', '?everywhere', 200],
  ['laptop', 'GET', '', 200],
  // Ended by somebody else.
  ['phone', 'PATCH', '?user=bob', 200],
  ['desk', 'GET', '', 200],
  // Nobody's: refused on both.
  ['desk', 'POST', '?user=', 500],
  ['desk', 'PATCH', `?user=${'x'.repeat(257)}`, 500],
]

/** Asks `ask` all steps, each device with the cookie it was given last. */
async function answers(ask: Ask): Promise<Answer[]> {
  const jars = new Map<string, string>()
  const out: Answer[] = []
  for (const [device, method, query] of STEPS) {
    const cookie = jars.get(device)
    const response = await ask(`/api/session${query}`, {
      method,
      headers: { accept: 'application/json', ...(cookie ? { cookie } : {}) },
    })
    const cookies = response.headers.getSetCookie()
    for (const line of cookies) jars.set(device, line.split(';')[0] ?? '')
    out.push({ status: response.status, body: await response.text(), cookies })
  }
  return out
}

/** Compares both runtimes; the number of failed checks. */
export async function compareOwners(ts: Ask, rust: Ask): Promise<number> {
  const [a, b] = [await answers(ts), await answers(rust)]
  const problems = STEPS.flatMap(([device, method, query, status], i) => {
    const [x, y] = [a[i], b[i]]
    const label = `${device}: ${method} ${query.slice(0, 20)}`
    if (!x || !y) return [`${label}: no answer`]
    const found: string[] = []
    if (x.status !== status || y.status !== status)
      found.push(`${label}: status ${x.status} and ${y.status}, not ${status}`)
    // The id of a request that failed is in its body.
    if (status < 500 && x.body !== y.body) found.push(`${label}: ${x.body} ≠ ${y.body}`)
    if (!sameCookieShapes(x.cookies, y.cookies))
      found.push(`${label}: cookies ${x.cookies.map(masked)} ≠ ${y.cookies.map(masked)}`)
    return found
  })
  // What the people see, not only that both say the same.
  const users = [4, 5, 7, 10, 12].map((i) => a[i]?.body)
  const [ann, bob, none] = ['{"user":"ann"}', '{"user":"bob"}', '{"user":null}']
  if (JSON.stringify(users) !== JSON.stringify([ann, none, bob, none, none]))
    problems.push(`who is signed in: ${users}`)
  console.log(
    `${problems.length ? '✗' : '✓'} all sessions of a person end on both runtimes${problems.length ? `\n  ${problems.join('\n  ')}` : ''}`,
  )
  return problems.length ? 1 : 0
}
