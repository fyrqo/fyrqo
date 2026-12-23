import './setup.ts'
import { expect, test } from 'bun:test'
import { liveSignals } from '../../src/cli/dev-signals.ts'
import { type Signal, signal } from '../../src/core/index.ts'

class User {
  constructor(readonly name: string) {}
  greeting(): string {
    return `Hello ${this.name}`
  }
}

test('an edited island goes on with the same values: shared objects stay one, and lists keep their class', () => {
  const live = liveSignals('fyrqo.test.signals')
  /** Starts an island as its compiled code does. */
  const start = (file: string, signals: Record<string, Signal<unknown>>): HTMLElement => {
    const el = document.createElement('fyrqo-island')
    el.dataset.c = `/_fyrqo/components/List-${file}.js`
    el.dataset.e = 'List'
    document.body.append(el)
    const run = (begin: () => unknown) => {
      begin()
      return () => {}
    }
    const names = () => {
      for (const [name, value] of Object.entries(signals)) live.capture('List', name, value)
    }
    live.mount(run, names, el)
    return el
  }
  const chosen = { name: 'b' }
  const old = start('aaaa1111', {
    rows: signal<unknown>([{ name: 'a' }, chosen]),
    chosen: signal<unknown>(chosen),
    users: signal<unknown>([new User('Ada')]),
    owner: signal<unknown>(new User('Ada')),
    actions: signal<unknown>([() => 'old']),
  })
  const next = document.createElement('fyrqo-island')
  next.dataset.c = '/_fyrqo/components/List-bbbb2222.js'
  next.dataset.e = 'List'
  live.refresh(document.body, () => old.replaceWith(next))
  const fresh = {
    rows: signal<unknown[]>([]),
    chosen: signal<unknown>(null),
    users: signal<User[]>([]),
    owner: signal<unknown>('new'),
    actions: signal<unknown>('new'),
  }
  live.mount(
    (begin) => {
      begin()
      return () => {}
    },
    () => {
      for (const [name, value] of Object.entries(fresh)) live.capture('List', name, value)
    },
    next,
  )
  expect(fresh.rows.value).toHaveLength(2)
  expect(fresh.rows.value[1]).toBe(fresh.chosen.value)
  expect(fresh.users.value[0]?.greeting()).toBe('Hello Ada')
  // What belongs to the old code starts fresh.
  expect([fresh.owner.value, fresh.actions.value]).toEqual(['new', 'new'])
  next.remove()
})
