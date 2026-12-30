import { expect, test } from 'bun:test'
import { allNotes, newNotes, targetLines } from '../../src/cli/dev-targets.ts'

const PRERENDERED = '/blog/[slug]: only for addresses that `prerender` made no file for'
const IMAGE = '/: line 17: <Image> has no form'

test('a line that only moved is not new', () => {
  const before = [IMAGE, 'src/a.ts:12 GET: `eval()` has no form']
  const now = ['/: line 19: <Image> has no form', 'src/a.ts:14 GET: `eval()` has no form']
  expect(newNotes(before, now)).toEqual([])
  expect(newNotes(before, [...now, PRERENDERED])).toEqual([PRERENDERED])
})

test('the first check says how much stays, and later ones only what is new', () => {
  const first = { duoryn: { stays: [IMAGE, PRERENDERED] }, rust: { stays: [] } }
  expect(targetLines(undefined, first)).toEqual([
    'stays JavaScript: 2 on Duoryn (`fyrqo check --targets` lists them)',
  ])
  expect(targetLines(first, first)).toEqual([])
  const next = { duoryn: { stays: [IMAGE] }, rust: { stays: ['src/a.ts:1 GET: no'] } }
  expect(targetLines(first, next)).toEqual(['stays JavaScript on Rust: src/a.ts:1 GET: no'])
})

test('an app that nobody can check says why once', () => {
  const none = { duoryn: { unknown: 'there is no TypeScript' }, rust: { stays: [] } }
  expect(targetLines(undefined, none)).toEqual(['not checked for Duoryn: there is no TypeScript'])
  expect(targetLines(none, none)).toEqual([])
  expect(allNotes('shop', none)).toEqual([
    'shop, Duoryn: not checked. there is no TypeScript',
    'shop, Rust: all of the app compiles',
  ])
})
