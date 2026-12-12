/**
 * Writes `crates/fyrqo/tests/fixtures/fmt.json`: `fyrqo/fmt` calls and their TS output. The
 * Rust `fyrqo::fmt` must return the same (`cargo test`); the TS test checks the file is current.
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { bytes, date, number, plural, toTime } from '../packages/fyrqo/src/fmt/index.ts'

const fmt = { number, plural, toTime, date, bytes }

type Call = [keyof typeof fmt, ...unknown[]]

export const calls: Call[] = [
  ['number', 0],
  ['number', 7],
  ['number', 999],
  ['number', 1000],
  ['number', 1234567.891],
  ['number', -9876543.21],
  ['number', 1234.5, { decimals: 2 }],
  ['number', 1234.565, { decimals: 2 }],
  ['number', 0.5, { decimals: 0 }],
  ['number', 1e21],
  ['number', 1234567, { separator: ' ', point: ',' }],
  ['number', 1234.5, { decimals: 1, separator: '.', point: ',' }],
  ['number', 0.1 + 0.2],
  ['plural', 0, 'post'],
  ['plural', 1, 'post'],
  ['plural', 2, 'post'],
  ['plural', 1500, 'visit'],
  ['plural', 3, 'child', 'children'],
  ['toTime', '2026-12-08'],
  ['toTime', '2026-12-08T10:30:00Z'],
  ['toTime', '2026-12-08T10:30:00.5Z'],
  ['toTime', '2026-12-08T10:30+02:00'],
  ['toTime', '2026-12-08T10:30:15.123456-05:30'],
  ['toTime', '2026-02-31'],
  ['toTime', 'not a date'],
  // A zone with a non-ASCII character: invalid, never a crash (Rust sliced it by bytes).
  ['toTime', '2024-01-01T10:00+1é1'],
  ['date', '2024-01-01T10:00+é111'],
  // The text is trimmed as JavaScript trims: a byte-order mark is white space, U+0085 is not.
  ['toTime', '\uFEFF2026-12-08\u2029'],
  ['toTime', '\u00852026-12-08'],
  // One grammar on both runtimes (audit 64): an offset after a date alone, `±HHmm`, a space for the `T`, a fraction
  // with no digits, a colon out of place, a year below 100 (not 1900 and up), a time past a Date's range.
  ['toTime', '2026-12-12Z'],
  ['toTime', '2026-12-12+05:30'],
  ['toTime', '2026-12-12-0530'],
  ['toTime', '2026-12-08T10:30+0200'],
  ['toTime', '2026-12-08 10:30:15Z'],
  ['toTime', '2026-12-08T10:30:15.Z'],
  ['toTime', '2026-12-08T10:30:15.'],
  ['toTime', '2026-12-08T10:30+0:200'],
  ['toTime', '2026-12-08T10:30+02:0'],
  ['toTime', '2026-12-08T10:30Z '],
  ['toTime', '2026-12-08T10'],
  ['toTime', '2026-12-08T'],
  ['toTime', '2026-1-08'],
  ['toTime', '0026-01-01'],
  ['toTime', '2026-13-45T25:61'],
  ['toTime', null],
  ['date', '2026-12-12Z'],
  ['date', '2026-12-12-05:30', 'YYYY-MM-DD HH:mm'],
  ['date', 8.64e15, 'YYYY'],
  ['date', 8.64e15 + 1],
  ['date', -8.64e15 - 1],
  ['date', null],
  ['date', '2026-12-08'],
  ['date', '2026-12-08T10:30:15Z', 'DD MMM YYYY, HH:mm:ss'],
  ['date', '2026-12-08', 'ddd D MMMM YYYY'],
  ['date', 0, 'YYYY-MM-DD HH:mm'],
  ['date', -86400000, 'D/M/YYYY'],
  ['date', '2024-02-29', '[Day] D [of] MMMM'],
  ['date', 1733659200123, 'YYYY-MM-DDTHH:mm:ss'],
  ['date', '2026-12-08', '[a[b] D [[] [D]D'],
  ['date', '2026-12-08', 'D] [unclosed YYYY [x'],
  ['date', 'nope'],
  ['bytes', 0],
  ['bytes', 1023],
  ['bytes', 1024],
  ['bytes', 1536],
  ['bytes', 10 * 1024 * 1024 + 1],
  ['bytes', 5.5 * 1024 ** 3],
  ['bytes', 2 * 1024 ** 5],
]

export function cases(): { call: string; args: unknown[]; out: unknown }[] {
  return calls.map(([name, ...args]) => {
    const f = fmt[name] as (...a: unknown[]) => unknown
    const out = f(...args)
    return { call: name, args, out: typeof out === 'number' && Number.isNaN(out) ? 'NaN' : out }
  })
}

if (import.meta.main) {
  const file = join(import.meta.dir, '..', 'crates', 'fyrqo', 'tests', 'fixtures', 'fmt.json')
  writeFileSync(file, `${JSON.stringify(cases(), null, 2)}\n`)
  console.log(`wrote ${file}`)
}
