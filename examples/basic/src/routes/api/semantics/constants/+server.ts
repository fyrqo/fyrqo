import { json } from 'fyrqo/server'
import '../../../../lib/first-ticket.ts'
import { PLANS, planOf } from '../../../../lib/plans.ts'
import { ticket } from '../../../../lib/tickets.ts'

const STARTED = Date.now()
const NAMES = PLANS.map((plan) => plan.name.toUpperCase())
/** Each made from the ones before it. */
const LIMITS = { names: NAMES, most: NAMES.length * 2, since: STARTED }
/** The second one: a module that is imported for what it does took the first. */
const TICKET = ticket()

let firstStarted = 0
let requests = 0

/**
 * GET /api/semantics/constants: the constants of a module and of one it imports are made once, in order. An object
 * in one is the same object wherever it is read, and a time is the one of the start, on every request.
 */
export function GET() {
  if (firstStarted === 0) firstStarted = STARTED
  requests++
  const team = planOf('team')
  return json({
    names: NAMES,
    most: LIMITS.most,
    places: PLANS.map((plan) => PLANS.indexOf(plan)),
    found: PLANS.findIndex((plan) => plan === team),
    same: team === PLANS[1] && LIMITS.names === NAMES,
    steady: STARTED === firstStarted && LIMITS.since === STARTED && STARTED <= Date.now(),
    counted: requests > 0,
    ticket: TICKET,
  })
}
