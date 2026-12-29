/**
 * What of an app stays JavaScript on each compiled target (RFC 0049), whatever it runs on: `fyrqo dev` asks after a build,
 * in a process of its own, so that no answer waits for it.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DEV_TARGETS } from '#config/defaults-services'
import { build } from './build.ts'
import type { ResolvedConfig } from './config.ts'
import { NOTES_MARK } from './dev-targets.ts'
import { type DevBundle, staysInDuoryn } from './duo-build.ts'
import { staysInRust } from './rust.ts'
import { loadServices } from './service-run.ts'

/** The targets that can leave some code to JavaScript. */
export type CheckedTarget = ResolvedConfig['dev']['targets'][number]

/** What stays, by target, or why nobody can say. */
export type TargetNotes = Partial<
  Record<CheckedTarget, { readonly stays: readonly string[] } | { readonly unknown: string }>
>

/** The same for `fyrqo check --targets`, which bundles the app in the work folder first and takes the bundle away. */
export async function projectTargets(
  root: string,
): Promise<{ name: string; notes: TargetNotes }[]> {
  const { app, services } = await loadServices(root, 'dev')
  const out: { name: string; notes: TargetNotes }[] = []
  for (const config of services.length ? services : [app]) {
    mkdirSync(config.workDir, { recursive: true })
    const outDir = mkdtempSync(join(config.workDir, 'check-'))
    const name = config.service?.name ?? ''
    try {
      const { serverEntry, devStyles } = await build(config, { dev: true, outDir })
      const { manifest, options } = devStyles ?? {}
      const bundle = { serverEntry, ...(manifest && options ? { manifest, options } : {}) }
      out.push({
        name,
        notes: await targetNotes(root, name || undefined, bundle, DEV_TARGETS),
      })
    } finally {
      rmSync(outDir, { recursive: true, force: true })
    }
  }
  return out
}

/** Looks at the app `service` of `root`, whose bundle for development is `bundle`. */
export async function targetNotes(
  root: string,
  service: string | undefined,
  bundle: DevBundle,
  targets: readonly CheckedTarget[],
): Promise<TargetNotes> {
  const { app, services } = await loadServices(root, 'dev')
  const config = services.find((one) => one.service?.name === service) ?? app
  const out: TargetNotes = {}
  for (const target of targets)
    try {
      out[target] = {
        stays: await (target === 'rust' ? staysInRust(config) : staysInDuoryn(config, bundle)),
      }
    } catch (error) {
      out[target] = { unknown: error instanceof Error ? error.message : String(error) }
    }
  return out
}

// The process of its own that `dev-targets.ts` starts. The app's modules may write to the same output, so the answer has a mark.
if (import.meta.main) {
  const [root = '', service = '', ...targets] = process.argv.slice(2)
  const bundle: DevBundle = await Bun.stdin.json()
  const wanted = targets.filter((target) => target === 'duoryn' || target === 'rust')
  const notes = await targetNotes(root, service || undefined, bundle, wanted)
  await Bun.write(Bun.stdout, `\n${NOTES_MARK}${JSON.stringify(notes)}\n`)
  process.exit(0)
}
