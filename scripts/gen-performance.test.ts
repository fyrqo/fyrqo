import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { amount, count, END, START, withResults } from './gen-performance.ts'
import { comparison, round } from './runtimes-fixture.ts'

const empty = ['machine', 'best', 'behind', 'open', 'routes']
  .map((block) => `Before ${block}.\n\n${START(block)}\nold\n${END(block)}\n`)
  .join('\n')

/** What the page has in one block. */
function made(block: string, data = comparison): string {
  const page = withResults(empty, data)
  return page.slice(page.indexOf(START(block)) + START(block).length, page.indexOf(END(block)))
}

test('numbers have as many digits as a run can tell', () => {
  expect([213_456, 9_876, 987, 51, 0].map(count)).toEqual(['213,000', '9,880', '987', '51', '0'])
  expect([1234.5, 38.2, 9.44, 0.256, 0].map(amount)).toEqual(['1,235', '38', '9.4', '0.26', '0'])
})

test('the text around the tables stays, and the same data gives the same page', () => {
  const page = withResults(empty, comparison)
  expect(page).toContain('Before machine.')
  expect(page).not.toContain('old')
  expect(withResults(page, comparison)).toBe(page)
  expect(() => withResults('A page without the blocks', comparison)).toThrow('has no block')
})

test('says what was measured and on what', () => {
  const block = made('machine')
  expect(block).toContain('| Fyrqo | 0.32.0 and 13 later commits, up to [98bf6fd]')
  expect(block).toContain('a virtual machine: Test 1, 12 processors, 15 GB of memory, linux-x64')
  expect(block).toContain('Bun 1.5.0 and Rust 1.101.0')
  const released = { ...comparison, fyrqo: { ...comparison.fyrqo, ahead: 0 } }
  expect(made('machine', released)).toContain('| Fyrqo | 0.32.0, commit [98bf6fd]')
})

test('puts the runtimes in order for each route', () => {
  expect(made('best')).toContain('| Small JSON | Rust 122,000, Bun 80,100 | Rust | Bun | Bun |')
  expect(made('best')).toContain('| Page with 50 rows | Rust 9,880 |')
  expect(made('best')).not.toContain('Static file')
})

test('lists what is below half of the bare server, the widest gap first', () => {
  expect(made('behind')).toContain('| Bun: Small JSON | 45% | 38 | 21 |')
  expect(made('behind')).not.toContain('Rust')
  const close = { ...comparison, results: comparison.results.slice(2) }
  expect(made('behind', close)).toContain('No route is below 50%')
})

test('a server beside further open connections stands under the same one without them', () => {
  const block = made('open')
  expect(block).toContain('asks for the small JSON every 4 seconds')
  expect(block).toContain('| Fyrqo on Rust | 0 | 60,000 | 100% | 0.5 | 2.3 | 40 | 210 | 0% |')
  expect(block).toContain('| Fyrqo on Rust | 10,000 | 45,000 | 75% | 0.5 | 2.3 | 55 | 210 | 0% |')
  expect(block).not.toContain('Duoryn')
  expect(made('open', { ...comparison, beside: [] })).toContain('Not measured')
})

test('the text that people write names no result, which the next run would make wrong', () => {
  const page = readFileSync(join(import.meta.dir, '../docs/guide/performance.md'), 'utf8')
  const written = page
    .replaceAll(/<!-- (\w+):start [\s\S]*?<!-- \1:end -->/g, '')
    .replaceAll(/```[\s\S]*?```/g, '')
  expect(written).not.toContain('| ---: |')
  expect(written.match(/\d[\d.,]*\s*(?:%|ms|µs|MiB|MB|KB|requests|times)(?!\w)/g) ?? []).toEqual([])
})

test('has every server of a route, and says when requests failed', () => {
  const block = made('routes')
  expect(block).toContain('### Small JSON')
  expect(block).toContain('| **Fyrqo on Bun** | 80,100 | 45% | 0.5 | 2.3 | 12 | 38 | 210 | 0% |')
  expect(block).toContain('| Bun, bare | 178,000 |  | 0.5 |')
  expect(block).not.toContain('failed')
  const [first, ...rest] = comparison.results
  if (!first) throw new Error('The fixture has no results')
  const failed = { ...first, rounds: [round({ errors: 7 })] }
  expect(made('routes', { ...comparison, results: [failed, ...rest] })).toContain(
    '7 requests failed in these runs.',
  )
})
