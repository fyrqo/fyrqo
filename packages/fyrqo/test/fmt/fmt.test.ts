import { expect, test } from 'bun:test'
import { bytes, date, number, plural, toTime } from '../../src/fmt/index.ts'

test('number groups thousands', () => {
  expect(number(1234567.891)).toBe('1,234,567.891')
  expect(number(1234.5, { decimals: 2 })).toBe('1,234.50')
  expect(number(-1000)).toBe('-1,000')
  expect(number(1234567, { separator: ' ', point: ',' })).toBe('1 234 567')
})

test('plural picks the form', () => {
  expect(plural(1, 'post')).toBe('1 post')
  expect(plural(2, 'post')).toBe('2 posts')
  expect(plural(2, 'child', 'children')).toBe('2 children')
})

test('dates are UTC and deterministic', () => {
  expect(toTime('2026-12-08T10:30+02:00')).toBe(Date.UTC(2026, 11, 8, 8, 30))
  expect(date('2026-12-08', 'ddd D MMMM YYYY')).toBe('Tue 8 December 2026')
  expect(date('2024-02-29', '[Day] D [of] MMM')).toBe('Day 29 of Feb')
  expect(date('garbage')).toBe('Invalid Date')
})

test('date: brackets keep text up to the first `]`; an unclosed `[` is kept, in linear time', () => {
  const t = '2026-12-08'
  expect(date(t, '[a[b] D')).toBe('a[b 8')
  expect(date(t, '[[] [] [D]D')).toBe('[  D8')
  expect(date(t, '[D] [unclosed D')).toBe('D [unclosed 8')
  expect(date(t, 'D] [YYYY')).toBe('8] [2026')
  expect(date(t, 'MMMMMMDDDddd')).toBe('December12088Tue')
  // Was quadratic: the bracket regex rescanned to the end from every `[` (seconds on this).
  const start = performance.now()
  expect(date(t, '['.repeat(100_000))).toBe('['.repeat(100_000))
  expect(performance.now() - start).toBeLessThan(250)
})

test('bytes', () => {
  expect(bytes(1536)).toBe('1.5 KB')
  expect(bytes(10 * 1024 * 1024)).toBe('10 MB')
})

test('rounding promotes byte units and suppresses negative zero', () => {
  expect(bytes(1023.9)).toBe('1 KB')
  expect(bytes(1048575)).toBe('1 MB')
  expect(number(-0.001, { decimals: 2 })).toBe('0.00')
})
