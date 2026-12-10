/** Regenerates the options table in the config docs from the config schema. `--check` fails if stale. */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { withOptions } from '../packages/fyrqo/src/cli/config-docs.ts'

const file = join(import.meta.dir, '..', 'docs', 'guide', 'config.md')
const before = readFileSync(file, 'utf8')
const after = withOptions(before)
if (process.argv.includes('--check')) {
  if (after !== before) {
    console.error('config.md is out of date: run bun scripts/gen-config-docs.ts')
    process.exit(1)
  }
} else if (after !== before) {
  writeFileSync(file, after)
  console.log('updated docs/guide/config.md')
}
