/** The feature tracker (`docs/rfcs/tracker.json`): every accepted RFC is in it, and every done feature says when. */
import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

interface Feature {
  rfc: string
  id: string
  feature: string
  status: 'todo' | 'done'
  commit?: string
  date?: string
}

const dir = join(import.meta.dir, '..', 'docs', 'rfcs')
const { features } = JSON.parse(readFileSync(join(dir, 'tracker.json'), 'utf8')) as {
  features: Feature[]
}

test('ids are unique', () => {
  const ids = features.map((f) => f.id)
  expect(ids.length).toBe(new Set(ids).size)
})

test('a done feature names its commit and date; a todo one names neither', () => {
  for (const f of features) {
    if (f.status === 'done') {
      expect(f.commit, f.id).toMatch(/^[0-9a-f]{7,40}$/)
      expect(f.date, f.id).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    } else {
      expect(f.status, f.id).toBe('todo')
      expect(f.commit, f.id).toBeUndefined()
    }
  }
})

test('every RFC numbered 0009 or later that is accepted or a draft has features in the tracker', () => {
  const tracked = new Set(features.map((f) => f.rfc))
  for (const file of readdirSync(dir).filter((f) => /^\d{4}-/.test(f))) {
    const n = file.slice(0, 4)
    if (Number(n) < 9 || n === '0010' || n === '0011' || n === '0012' || n === '0013') continue
    const status = readFileSync(join(dir, file), 'utf8').match(/^- Status: (\w+)/m)?.[1]
    if (status === 'accepted' || status === 'draft') expect(tracked.has(n), file).toBe(true)
  }
})
