#!/usr/bin/env bun
import { run } from '../src/cli/cli.ts'

try {
  await run(process.argv.slice(2))
} catch (e) {
  console.error(`\x1b[31merror\x1b[0m ${e instanceof Error ? e.message : String(e)}`)
  process.exit(1)
}
