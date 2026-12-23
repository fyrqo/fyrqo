import { EventEmitter } from 'node:events'

/** The server: one map for every client, as one Redis is for every process. */
const values = new Map()

class Client extends EventEmitter {
  async connect() {
    return this
  }
  duplicate() {
    return new Client()
  }
  async quit() {}
  async get(key) {
    const { value, until } = values.get(key) ?? {}
    return until > Date.now() ? value : null
  }
  async set(key, value, { EX = Infinity } = {}) {
    values.set(key, { value, until: Date.now() + EX * 1000 })
  }
  async del(key) {
    return Number(values.delete(key))
  }
  async keys() {
    return [...values.keys()]
  }
  async publish() {
    return 0
  }
  async subscribe() {}
  async unsubscribe() {}
}

export const createClient = () => new Client()
