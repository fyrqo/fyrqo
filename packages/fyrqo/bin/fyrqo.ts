#!/usr/bin/env bun
import { oldBun } from '../src/cli/bun-version.ts'

const fail = (message: string): never => {
  console.error(process.env.NO_COLOR ? `error ${message}` : `\x1b[31merror\x1b[0m ${message}`)
  process.exit(1)
}

// Not with the import above: a Bun that is too old stops at code it cannot read, which says nothing about the reason.
const { run } = await import('../src/cli/cli.ts').catch((e: unknown) => {
  const old = oldBun(Bun.version)
  if (old) return fail(`${old.message}: run \`${old.fix}\``)
  throw e
})

try {
  // The app's code runs in the app's folder, as on a server.
  await run(process.argv.slice(2), (root) => process.chdir(root))
} catch (e) {
  fail(e instanceof Error ? e.message : String(e))
}
