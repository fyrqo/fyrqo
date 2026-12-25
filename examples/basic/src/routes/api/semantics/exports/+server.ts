import { json } from 'fyrqo/server'
import {
  findPlan,
  formatted,
  LARGEST,
  nextTicket,
  PLANS,
  type Plan,
} from '../../../../lib/index.ts'
import { PLANS as OWN, planOf } from '../../../../lib/plans.ts'

const seats = (plan: Plan | undefined): string => formatted(plan ? plan.seats * 1000 : 0)

/** GET /api/semantics/exports: a name that an index passes on is the same value as in its own file. */
export function GET() {
  const first = nextTicket()
  return json({
    same: PLANS === OWN && findPlan(LARGEST) === planOf('team'),
    seats: PLANS.map((plan) => seats(plan)),
    missing: seats(findPlan('none')),
    counts: nextTicket() - first,
  })
}
