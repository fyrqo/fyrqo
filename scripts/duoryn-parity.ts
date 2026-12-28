/**
 * Compares random TypeScript functions with what the compiler makes of them in Duoryn:
 *
 *     FYRQO_DUORYN=duoryn-portable.mjs bun scripts/duoryn-parity.ts [files] [seed] [functions in a file]
 *
 * It says how many functions ran, how many stay JavaScript and why, and shows each call that gives something else.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { type Case, randomFile } from '../packages/fyrqo/test/compiler/duoryn-random.ts'
import { inFiles } from '../packages/fyrqo/test/compiler/duoryn-random-files.ts'
import { compared, type Difference } from '../packages/fyrqo/test/compiler/duoryn-run.ts'

const [files = 10, seed = 1, functions = 40] = process.argv.slice(2).map(Number)
const root = resolve(import.meta.dir, '..')
const folder = mkdtempSync(join(tmpdir(), 'fyrqo-duoryn-'))
const totals = {
  functions: 0,
  ran: 0,
  calls: 0,
  values: 0,
  errors: 0,
  stopped: 0,
  /** Left to the JavaScript: a cut went through a character. */
  halves: 0,
  differ: 0,
  rejected: 0,
}
const why = new Map<string, number>()

function show(
  { name, args, script, duoryn }: Difference,
  cases: readonly Case[],
  from: number,
): void {
  console.log(`\nseed ${from} ${name}(${args.map((a) => JSON.stringify(a)).join(', ')})`)
  console.log(cases.find((c) => c.name === name)?.code)
  console.log(`TypeScript ${JSON.stringify(script)}\nDuoryn     ${JSON.stringify(duoryn)}`)
}

for (let i = 0; i < files; i++) {
  const from = seed + i
  const { cases, ...file } = randomFile(from, functions, 12)
  // Every other program is spread over files.
  const { source, more } = from % 2 === 0 ? { ...file, more: {} } : inFiles(cases)
  const at = join(folder, String(from))
  mkdirSync(at)
  try {
    const { module, outcomes, differences, halves } = await compared(root, at, source, cases, more)
    totals.functions += cases.length
    totals.ran += module.functions.size
    for (const outcome of outcomes) {
      totals.calls++
      totals['value' in outcome ? 'values' : 'error' in outcome ? 'errors' : 'stopped']++
    }
    totals.differ += differences.length
    totals.halves += halves.length
    for (const [name, { rule }] of module.stays)
      if (/^f\d+$/.test(name)) why.set(rule.about, (why.get(rule.about) ?? 0) + 1)
    for (const difference of differences.slice(0, 3)) show(difference, cases, from)
  } catch (error) {
    for (const [name, text] of Object.entries({ ...more, 'app.ts': source }))
      writeFileSync(join(at, name), text)
    // Duoryn refuses what the compiler wrote.
    totals.rejected++
    console.log(`\nseed ${from}: ${error instanceof Error ? error.message : error}\n${at}`)
  }
}
if (totals.rejected === 0) rmSync(folder, { recursive: true, force: true })
for (const [about, count] of [...why].sort((a, b) => b[1] - a[1]))
  console.log(`${count} stay: ${about}`)
console.log(JSON.stringify(totals))
if (totals.differ + totals.rejected > 0) process.exit(1)
