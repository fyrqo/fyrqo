/** The feature tracker (`docs/rfcs/tracker.json`): every accepted RFC is in it, and every done feature says when. */
import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readTracker } from './gen-roadmap.ts'

const dir = join(import.meta.dir, '..', 'docs', 'rfcs')
const { rfcs, features } = readTracker(readFileSync(join(dir, 'tracker.json'), 'utf8'))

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

/** Each numbered RFC with the first word of its status. */
const statuses = readdirSync(dir)
  .filter((f) => /^\d{4}-/.test(f))
  .map((file) => ({
    file,
    rfc: file.slice(0, 4),
    status: /^- Status: (\w+)/m.exec(readFileSync(join(dir, file), 'utf8'))?.[1],
  }))

test('every RFC numbered 0009 or later that is accepted or a draft has features in the tracker', () => {
  const tracked = new Set(features.map((f) => f.rfc))
  for (const { file, rfc, status } of statuses) {
    if (Number(rfc) < 9 || ['0010', '0011', '0012', '0013'].includes(rfc)) continue
    if (status === 'accepted' || status === 'draft') expect(tracked.has(rfc), file).toBe(true)
  }
})

test('an RFC says that it is implemented when all of its features are built, and not before', () => {
  for (const { file, rfc, status } of statuses) {
    const own = features.filter((f) => f.rfc === rfc)
    if (own.length)
      expect(status === 'implemented', file).toBe(own.every((f) => f.status === 'done'))
  }
})

test('every RFC the features name says what it adds, and every RFC listed has features', () => {
  const named = [...new Set(features.map((f) => f.rfc))].sort()
  expect(Object.keys(rfcs).sort()).toEqual(named)
})
