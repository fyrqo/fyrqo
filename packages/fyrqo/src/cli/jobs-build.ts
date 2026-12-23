/**
 * What the build does for `src/jobs` (RFC 0023): the server entry's imports, `jobs.json` for the Rust runtime (each
 * job's options resolved, and the offsets of the schedules' time zones), and what the hosts' configs need.
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { builtJobs, jobsManifest, type QueueNames } from '#jobs'
import { portableError } from '#openapi/portable'
import type { JobsManifest } from '#spec'
import type { ResolvedConfig } from './config.ts'
import { moduleFiles } from './modules.ts'

/** `src/jobs/<name>.ts`: one job each, named by its file. */
export const jobFiles = (
  config: Pick<ResolvedConfig, 'jobsDir'>,
): { name: string; file: string }[] => moduleFiles(config.jobsDir)

/**
 * The server entry's part for the jobs: imports, the `jobs` export, and what `createHandler` gets. `scheduled` is false
 * when another app runs the schedules of the folder. `names`: what jobs are called in the queue.
 */
export function jobsEntry(
  files: { name: string; file: string }[],
  importPath: (file: string) => string,
  scheduled = true,
  names: QueueNames = {},
): { imports: string[]; exports: string; arg: string } {
  if (files.length === 0) return { imports: [], exports: '', arg: '' }
  const imports = [
    `import { jobsHost${scheduled ? '' : ', unscheduled'} } from '@fyrqo/jobs'`,
    ...files.map((j, i) => `import * as job${i} from ${JSON.stringify(importPath(j.file))}`),
  ]
  const map = files.map((j, i) => `${JSON.stringify(j.name)}: job${i}.default`).join(', ')
  const named = Object.keys(names).length > 0 ? `, names: ${JSON.stringify(names)}` : ''
  return {
    imports,
    exports: `/** \`src/jobs/*\` modules: what each default-exports (\`job()\`). */\nexport const jobs = ${scheduled ? `{ ${map} }` : `unscheduled({ ${map} })`}\n`,
    arg: `, jobs: { modules: jobs, host: jobsHost${named} }`,
  }
}

/**
 * Writes `server/jobs.json` (the Rust runtime reads it) when the app has jobs; returns the manifest. `portable`: the
 * payloads' schemas must be ones the Rust runtime can check. `names`: what jobs are called in the queue.
 */
export async function writeJobsManifest(
  serverDir: string,
  serverEntry: string,
  portable: boolean,
  names: QueueNames,
): Promise<JobsManifest | undefined> {
  const jobs = await builtJobs(serverEntry)
  if (Object.keys(jobs).length === 0) return undefined
  const manifest = { ...jobsManifest(jobs, Date.now(), (m) => console.warn(`  ${m}`)), names }
  const payloads = Object.entries(manifest.jobs ?? {}).map(([name, spec]) => [`job ${name}`, spec])
  const problem = portable && portableError(Object.fromEntries(payloads))
  if (problem) throw new Error(problem)
  writeFileSync(join(serverDir, 'jobs.json'), JSON.stringify(manifest))
  return manifest
}
