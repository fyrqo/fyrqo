/**
 * Named apps with one jobs folder, or one queue. Each app runs the jobs of its folder, so without a rule each would run
 * every schedule in it. One of them does: the first in the config, unless `server.jobs` of an app says otherwise. And
 * apps with one queue would take each other's jobs where two have one of the same name.
 */
import { readFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { JOBS_DRIVER } from '#config/defaults'
import { realPath } from '#config/fs'
import { isRecord } from '#config/guards'
import { loadConfig, type ResolvedConfig } from './config.ts'
import { jobFiles, jobsEntry, type QueueShare } from './jobs-build.ts'
import { isStatic } from './languages/hosts.ts'
import type { ResolvedService } from './services.ts'
import { type SharedSchedules, schedulesNote } from './shared-schedules.ts'
import { local, ownDrivers } from './worker-state.ts'

interface Project {
  /** The project's own `server.jobs`, which its apps inherit. */
  mode: ResolvedConfig['server']['jobs']
  /** Its named apps, in the config's order. */
  apps: ResolvedConfig[]
}

/** The project around an app, for as long as its config is in use. */
const projects = new WeakMap<ResolvedService, Promise<Project>>()

async function readProject(config: ResolvedConfig, own: ResolvedService): Promise<Project> {
  const { root, stage } = config
  const apps: ResolvedConfig[] = []
  for (const name of Object.keys(config.services)) {
    if (name === own.name) apps.push(config)
    // What is wrong with another app is said where that one is built.
    else
      apps.push(
        ...(await loadConfig(root, stage, {}, name).then(
          (app) => [app],
          () => [],
        )),
      )
  }
  return { mode: (await loadConfig(root, stage)).server.jobs, apps }
}

function projectOf(config: ResolvedConfig, own: ResolvedService): Promise<Project> {
  const known = projects.get(own) ?? readProject(config, own)
  projects.set(own, known)
  return known
}

const nameOf = ({ service }: ResolvedConfig): string => service?.name ?? ''

/** `server.jobs`, where the app itself sets it: its entry in the config or its start file. */
function ownMode(app: ResolvedConfig, project: Project): string | undefined {
  const { jobs } = app.server
  return app.services[nameOf(app)]?.server?.jobs ?? (jobs === project.mode ? undefined : jobs)
}

/** Whether something calls the schedules of an app where it is deployed. A static host runs no code. */
const keepsTime = (app: ResolvedConfig): boolean =>
  !isStatic(app) && !(isRecord(app.adapter) && app.adapter.target === 'pages')

/** What an app's queue is known by to other apps: its database, or the queue of its own. `undefined`: only it sees it. */
function sharedQueue({ root, app, hooksFile, rustDrivers }: ResolvedConfig): string | undefined {
  const own = ownDrivers(hooksFile)
  if (own('queue')) return `the queue in ${hooksFile}`
  if ((app.jobs?.driver ?? JOBS_DRIVER) === 'memory') return undefined
  if (own('db')) return `the database in ${hooksFile}`
  const native = rustDrivers?.find((driver) => driver.store === 'db')
  if (native) return native.maker
  const db = app.data?.db
  if (!db || local(db)) return undefined
  // One file, however an app writes its path (`app.db`, `./app.db`).
  return JSON.stringify([db.driver, db.path && resolve(root, db.path), db.binding])
}

/**
 * Who runs the schedules of `config`'s jobs folder, when another app has that folder too: `undefined` when there is
 * nothing to share out. Apps with one queue keep them, as its lock lets one app run each tick.
 */
export async function sharedSchedules(
  config: ResolvedConfig,
): Promise<SharedSchedules | undefined> {
  if (!config.service || jobFiles(config).length === 0) return undefined
  const project = await projectOf(config, config.service)
  const folder = realPath(config.jobsDir)
  const apps = project.apps.filter((app) => realPath(app.jobsDir) === folder)
  const able = apps.filter((app) => keepsTime(app) && app.server.jobs !== 'off')
  const asked = able.filter((app) => ownMode(app, project) !== undefined)
  const run = asked.length > 0 ? asked : able.slice(0, 1)
  const queues = new Set(run.flatMap((app) => sharedQueue(app) ?? []))
  const left = apps.filter((app) => !run.includes(app) && !queues.has(sharedQueue(app) ?? ''))
  if (run.length === 0 || left.length === 0) return undefined
  return {
    folder: relative(config.root, config.jobsDir),
    run: run.map(nameOf),
    left: left.map(nameOf),
  }
}

/**
 * What the jobs of `config` are called in a queue that other apps use too: where one of them has a job of the same name
 * from another file, the name there begins with the app's. Apps with one file for it have one name for it. And the names
 * of all jobs there that `config` does not have.
 */
export async function queueNames(config: ResolvedConfig): Promise<Required<QueueShare>> {
  const own = config.service && sharedQueue(config)
  if (!config.service || own === undefined) return { names: {}, others: [] }
  const { apps } = await projectOf(config, config.service)
  const jobs = apps
    .filter((app) => sharedQueue(app) === own)
    .flatMap((app) =>
      jobFiles(app).map(({ name, file }) => ({ app: nameOf(app), name, file: realPath(file) })),
    )
  const inQueue = (file: string, name: string): string => {
    const known = jobs.filter((job) => job.name === name)
    const first = known.find((job) => job.file === file)
    return first && known.some((job) => job.file !== file) ? `${first.app}/${name}` : name
  }
  const here = jobFiles(config).map(({ name, file }) => [name, inQueue(realPath(file), name)])
  const mine = new Set(here.map(([, there]) => there))
  const all = new Set(jobs.map(({ name, file }) => inQueue(file, name)))
  return {
    names: Object.fromEntries(here.filter(([name, there]) => name !== there)),
    others: [...all].filter((name) => !mine.has(name)).sort(),
  }
}

/** The server entry's part for the jobs of `config`, without the schedules that another app runs. */
export async function entryJobs(
  config: ResolvedConfig,
  importPath: (file: string) => string,
): Promise<ReturnType<typeof jobsEntry>> {
  const schedules = await sharedSchedules(config)
  const scheduled = !schedules?.left.includes(nameOf(config))
  return jobsEntry(jobFiles(config), importPath, scheduled, await queueNames(config))
}

/** `sharedSchedules` for what a build says and notes: only where a job has a schedule, as its file is written. */
export const saidSchedules = async (
  config: ResolvedConfig,
): Promise<SharedSchedules | undefined> =>
  jobFiles(config).some(({ file }) => /\bschedule\b/.test(readFileSync(file, 'utf8')))
    ? sharedSchedules(config)
    : undefined

/** What there is to say of `apps`, each note once. */
export async function scheduleNotes(apps: readonly ResolvedConfig[]): Promise<Set<string>> {
  const all = await Promise.all(apps.map(saidSchedules))
  return new Set(all.flatMap((schedules) => (schedules ? schedulesNote(schedules) : [])))
}
