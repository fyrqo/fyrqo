export default class Stripe {
  prices = { retrieve: async (id) => ({ id, unit_amount: 1200 }) }
}
