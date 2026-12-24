import { expect, test } from 'bun:test'
import { endOfLog } from './preflight-log.ts'

const passes = (count: number): string[] =>
  Array.from({ length: count }, (_, i) => `(pass) test ${i}`)

test('the error of a failed test stands before the last lines of a long log', () => {
  const error = ['error: expect(received).toBe(expected)', 'Expected: 1', 'Received: 2']
  const log = [
    ...passes(5),
    ...error,
    '(fail) a test',
    ...passes(500),
    '',
    ' 505 pass',
    ' 1 fail',
    '',
  ]
  const shown = endOfLog(log.join('\n')).split('\n')
  expect(shown.slice(0, 6)).toEqual([...error, '(fail) a test', '', '(pass) test 303'])
  expect(shown.slice(-2)).toEqual([' 505 pass', ' 1 fail'])
  expect(shown).toHaveLength(205)
})

test('a short log is shown once, and a very long error by its end', () => {
  const short = ['error: no', '(fail) a test', ' 1 fail'].join('\n')
  expect(endOfLog(short)).toBe(short)
  const page = Array.from({ length: 1000 }, (_, i) => `line ${i}`)
  const shown = endOfLog([...page, '(fail) a page', ...passes(200)].join('\n')).split('\n')
  expect(shown.slice(0, 2)).toEqual(['line 921', 'line 922'])
  expect(shown.slice(79, 81)).toEqual(['(fail) a page', ''])
})
