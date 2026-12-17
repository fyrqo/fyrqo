import { resolve } from 'node:path'
import type { BuildConfig, BuildMetafile, BuildOutput, BunPlugin } from 'bun'

const installed = /(?:^|[\\/])node_modules[\\/]/
const script = /\.[cm]?js$/

/**
 * Find package entry points whose entire bundled graph is installed JS and JSON.
 * Propagate exclusions backwards, including around cycles. An import of CSS, an image,
 * JSX or a linked source must still go through the build plugins on every edit.
 */
export function nativeEntries(inputs: BuildMetafile['inputs']): Set<string> {
  const parents = new Map<string, string[]>()
  const blocked = new Set<string>()
  const entries = new Set<string>()
  for (const [path, input] of Object.entries(inputs)) {
    const dependency = installed.test(path)
    if (!dependency || !(script.test(path) || path.endsWith('.json'))) blocked.add(path)
    for (const imp of input.imports) {
      if (imp.external) continue
      if (!Object.hasOwn(inputs, imp.path)) {
        // Bun lists resolved but tree-shaken imports without an input of their own.
        if (!installed.test(imp.path) || !script.test(imp.path)) blocked.add(path)
        continue
      }
      if (!dependency && installed.test(imp.path) && script.test(imp.path)) entries.add(imp.path)
      const list = parents.get(imp.path) ?? []
      list.push(path)
      parents.set(imp.path, list)
    }
  }
  for (const path of blocked) for (const parent of parents.get(path) ?? []) blocked.add(parent)
  return new Set([...entries].filter((path) => !blocked.has(path)).map((path) => resolve(path)))
}

/** Keep installed modules in Bun's native module cache for this dev server's lifetime. */
export class DevPackages {
  private entries?: Set<string>

  async bundle(config: BuildConfig): Promise<BuildOutput> {
    // The first graph is also the eligibility check. Never evaluate that bundle and
    // then load a second instance of the same package on the first edit.
    if (!this.entries) {
      const probe = await Bun.build(config)
      if (!probe.success || !probe.metafile) return probe
      this.entries = nativeEntries(probe.metafile.inputs)
      if (!this.entries.size) return probe
    }
    const entries = this.entries
    if (!entries.size) return Bun.build(config)
    const packages: BunPlugin = {
      name: 'fyrqo:dev-packages',
      setup(build) {
        build.onResolve({ filter: /^[@a-zA-Z0-9_]/ }, (args) => {
          try {
            const path = Bun.resolveSync(args.path, args.resolveDir)
            if (entries.has(path)) return { path, external: true }
          } catch {
            // Leave aliases, virtual modules and diagnostics to the bundler.
          }
        })
      },
    }
    return Bun.build({ ...config, plugins: [...(config.plugins ?? []), packages] })
  }
}
