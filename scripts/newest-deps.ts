/**
 * The npm packages that `fyrqo` and `create-fyrqo` install, and those that a new app gets, stay at their newest version:
 *
 *   bun scripts/newest-deps.ts   fails when one of them has had a newer version for longer than `WAIT_DAYS`
 *
 * The Release workflow runs it before it prepares the next version, never while it publishes one. Dependabot proposes
 * a new version a day after it came out (`.github/dependabot.yml`), so there is time to merge it before this fails. It
 * does not know the versions in the starters (`starterPackages`).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { starterPackages } from '../packages/create-fyrqo/src/scaffold.ts'
import { record } from '../packages/fyrqo/src/config/guards.ts'
import { packages } from './publish.ts'
import { answerOf } from './registries.ts'

const ROOT = join(import.meta.dir, '..')
/** Days a newer version may be out before a release waits for it. A tampered release is mostly found by then. */
export const WAIT_DAYS = 3
const DAY = 86_400_000

/** What npm says of a package: its newest version, and when each version came out. */
export interface Published {
  latest: string
  time: Record<string, unknown>
}

/** Why `version` of `name`, or a range, holds up a release at `now`; `undefined` when it does not. */
export function behind(
  name: string,
  version: string,
  { latest, time }: Published,
  now: number,
): string | undefined {
  if (Bun.semver.satisfies(latest, version)) return undefined
  const out = Date.parse(String(time[latest]))
  if (Number.isNaN(out)) return `${name}: npm does not say when ${latest} came out`
  const days = Math.floor((now - out) / DAY)
  if (days < WAIT_DAYS) return undefined
  return `${name} ${version}: ${latest} is out for ${days} days. Update it and run the tests`
}

/** The npm packages that the published packages install, with the version each asks for. */
export function installed(root = ROOT): [name: string, version: string][] {
  return packages(root).flatMap(({ dir }) => {
    const manifest = record(JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8')))
    return Object.entries(record(manifest?.dependencies) ?? {}).map(
      ([name, version]): [string, string] => [name, String(version)],
    )
  })
}

/** Asks npm about a package. */
async function published(name: string): Promise<Published> {
  const about = record(
    await answerOf(`https://registry.npmjs.org/${name}`, { accept: 'application/json' }, (a) =>
      a.json(),
    ),
  )
  const latest = record(about?.['dist-tags'])?.latest
  if (typeof latest !== 'string') throw new Error(`npm names no newest version of ${name}`)
  return { latest, time: record(about?.time) ?? {} }
}

if (import.meta.main) {
  const now = Date.now()
  const found = await Promise.all(
    [...installed(), ...starterPackages()].map(async ([name, version]) =>
      behind(name, version, await published(name), now),
    ),
  )
  const problems = found.filter((problem) => problem !== undefined)
  for (const problem of problems) console.error(problem)
  if (problems.length > 0) process.exit(1)
  console.log('The packages that fyrqo and new apps install are at their newest version.')
}
