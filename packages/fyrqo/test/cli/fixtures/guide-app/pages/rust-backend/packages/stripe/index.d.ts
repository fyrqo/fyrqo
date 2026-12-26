export default class Stripe {
  constructor(key: string)
  prices: { retrieve(id: string): Promise<{ id: string; unit_amount: number | null }> }
}
