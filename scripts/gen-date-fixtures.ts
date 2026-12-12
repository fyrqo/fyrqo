/**
 * Writes `crates/fyrqo/tests/fixtures/dates.json`: what `new Date(text).toISOString()` gives in compiled code. Each
 * input is read with the grammar the compiler checks literals with (`readIsoDate`), and that reading is held to the
 * JavaScript engine running this script: a time it reads is the engine's time, one it finds invalid the engine finds
 * invalid. The Rust `fyrqo::js::date_iso` must return the same (`cargo test`); the TS test checks the file is current.
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readIsoDate } from '../packages/fyrqo/src/compiler/rust/date.ts'

export const inputs: string[] = [
  // The audit's timestamp, and the forms of the format: a date alone is UTC, an offset moves the time.
  '2026-12-12T15:15:30+05:30',
  '2026-12-12T09:45:30.123-08:00',
  '2026-12-12T10:00Z',
  '2026-12-12T10:00:00Z',
  '2026-12-12T10:00:00.5Z',
  '2026-12-12T10:00:00.12345Z',
  '2026-12-12T23:59:59.9999999999Z',
  '2026-12-12T10:00:00+00:00',
  '2026-12-12T10:00:00-00:00',
  '2026-12-12T10:00:00+23:59',
  '2026-12-12',
  '2026-12',
  '2026',
  '2026-12T10:00Z',
  '2026T10:00Z',
  '1970-01-01T00:00:00.001Z',
  '0000-01-01T00:00Z',
  '0001-01-01',
  '+002026-12-12',
  '-000001-01-01T00:00:00Z',
  '-000001-12-31',
  // Leap days, and a day past the month's end, which rolls over as the engines roll it.
  '2024-02-29',
  '2026-02-29',
  '2026-02-30',
  '2026-04-31T00:00Z',
  '2000-02-29T12:00:00Z',
  '1900-02-29',
  // The end of a day, and the edges of a Date's range.
  '2026-12-12T24:00Z',
  '2026-12-12T24:00:00.000Z',
  '2026-12-12T24:00+01:00',
  '+275760-09-13T00:00:00.000Z',
  '+275760-09-13T01:00+01:00',
  '-271821-04-20T00:00:00.000Z',
  '-271821-04-19T23:00-01:00',
  // Invalid in the format: a RangeError on both runtimes.
  '2026-13-01',
  '2026-00-01',
  '2026-12-00',
  '2026-12-32',
  '2026-12-12T24:00:01Z',
  '2026-12-12T24:00:00.001Z',
  '2026-12-12T25:00Z',
  '2026-12-12T10:60Z',
  '2026-12-12T10:00:60Z',
  '2026-12-12T10:00:00+24:00',
  '2026-12-12T10:00:00+05:60',
  '-000000-01-01T00:00:00Z',
  '+275760-09-13T00:00:00.001Z',
  '-271821-04-19T23:59:59.999Z',
  '2026-13-01T10:00',
  // A date-time without an offset: local time, which JavaScript reads in the server's zone.
  '2026-12-12T10:00',
  '2026-12-12T10:00:00',
  '2026-12-12T10:00:00.000',
  '2026T10:00',
  // Outside the format: what the engines make of it is their own (local time, mostly), or nothing.
  '2026-12-12 10:00Z',
  '2026-12-12t10:00z',
  '2026-12-12T10:00:00z',
  '2026-12-12Z',
  '2026-12-12T10:00+0530',
  '2026-12-12T10:00+05',
  '2026-12-12T10Z',
  '2026-12-12T',
  '2026-12-12TZ',
  '2026-12-12T10:00:00.Z',
  '2026-12-12T10:00:00,5Z',
  '+2026-12-12',
  '20266-12-12',
  '202-12-12',
  '2026-1-2',
  '20261212',
  ' 2026-12-12',
  '2026-12-12 ',
  '2026-12-12T10:00Z\n',
  '12/12/2026',
  'Dec 12 2026',
  'Sat, 12 Dec 2026 10:00:00 GMT',
  '２０２６-12-12',
  'not a date',
  '0',
  '1e3',
  '',
]

/** What the Rust runtime gives: the ISO string, or which error it throws. */
export type Expected = string | 'invalid' | 'local' | 'format'

export function cases(): { input: string; rust: Expected }[] {
  return inputs.map((input) => {
    const engine = new Date(input).getTime()
    const read = readIsoDate(input)
    if (read.kind === 'format') return { input, rust: 'format' }
    if (read.kind === 'local') {
      if (Number.isNaN(engine)) throw new Error(`${input}: local, but the engine finds it invalid`)
      return { input, rust: 'local' }
    }
    if (Number.isNaN(read.time)) {
      if (!Number.isNaN(engine))
        throw new Error(`${input}: invalid, but the engine reads ${engine}`)
      return { input, rust: 'invalid' }
    }
    if (read.time !== engine)
      throw new Error(`${input}: ${read.time}, but the engine reads ${engine}`)
    return { input, rust: new Date(engine).toISOString() }
  })
}

if (import.meta.main) {
  const file = join(import.meta.dir, '..', 'crates', 'fyrqo', 'tests', 'fixtures', 'dates.json')
  writeFileSync(file, `${JSON.stringify(cases(), null, 2)}\n`)
  console.log(`wrote ${file}`)
}
