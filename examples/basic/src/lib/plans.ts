export interface Plan {
  id: string
  name: string
  seats: number
}

export const PLANS: Plan[] = [
  { id: 'free', name: 'Free', seats: 1 },
  { id: 'team', name: 'Team', seats: 10 },
]

export const planOf = (id: string): Plan | undefined => PLANS.find((plan) => plan.id === id)
