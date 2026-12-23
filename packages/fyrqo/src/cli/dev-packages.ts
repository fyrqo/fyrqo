import { resolve } from 'node:path'
import type { BuildConfig, BuildMetafile, BuildOutput, BunPlugin } from 'bun'
import { exactly } from '#adapters/utils/host'

/** A file of an installed package. */
export const installed = /(?:^|[\\/])node_modules[\\/]/
const script = /\.[cm]?js$/

export type BuildInputs = BuildMetafile['inputs']

/**
 * The inputs that only work through the build: those `loads` refuses (it is asked for an import that was dropped as
 * unused too), and all that import one of them. Propagated backwards, including around cycles. An import of CSS, an
 * image, JSX or a linked source must still go through the build plugins.
 */
export function builtInputs(
  inputs: BuildInputs,
  loads: (path: string, input?: BuildInputs[string]) => boolean,
): Set<string> {
  const parents = new Map<string, string[]>()
  const blocked = new Set<string>()
  for (const [path, input] of Object.entries(inputs)) {
    if (!loads(path, input)) blocked.add(path)
    for (const imp of input.imports) {
      // `bun:wrap` is Bun's own helper for a `require` it cannot follow.
      if (imp.external || imp.path.startsWith('bun:')) continue
      // Bun lists resolved but tree-shaken imports without an input of their own.
      if (!Object.hasOwn(inputs, imp.path)) {
        if (!loads(imp.path)) blocked.add(path)
        continue
      }
      const list = parents.get(imp.path) ?? []
      list.push(path)
      parents.set(imp.path, list)
    }
  }
  for (const path of blocked) for (const parent of parents.get(path) ?? []) blocked.add(parent)
  return blocked
}

/** Find package entry points whose entire bundled graph is installed JS and JSON. */
export function nativeEntries(inputs: BuildInputs): Set<string> {
  const blocked = builtInputs(
    inputs,
    (path) => installed.test(path) && (script.test(path) || path.endsWith('.json')),
  )
  const entries = new Set<string>()
  for (const [path, input] of Object.entries(inputs))
    if (!installed.test(path))
      for (const imp of input.imports)
        if (Object.hasOwn(inputs, imp.path) && script.test(imp.path) && !blocked.has(imp.path))
          entries.add(resolve(imp.path))
  return entries
}

/** How the modules of a build write their imports of these entry points. */
const importsOf = (inputs: BuildInputs, entries: ReadonlySet<string>): string[] =>
  Object.values(inputs)
    .flatMap(({ imports }) => imports)
    .flatMap(({ path, original = '' }) =>
      /^[@\w]/.test(original) && entries.has(resolve(path)) ? [original] : [],
    )

/** Keep installed modules in Bun's native module cache for this dev server's lifetime. */
export class DevPackages {
  private entries?: Set<string>
  private readonly imports = new Set<string>()

  async bundle(config: BuildConfig): Promise<BuildOutput> {
    // The first graph is also the eligibility check. Never evaluate that bundle and
    // then load a second instance of the same package on the first edit.
    if (!this.entries) {
      const probe = await Bun.build(config)
      if (!probe.success || !probe.metafile) return probe
      const { inputs } = probe.metafile
      this.entries = nativeEntries(inputs)
      for (const path of importsOf(inputs, this.entries)) this.imports.add(path)
      if (!this.entries.size) return probe
    }
    const { entries, imports } = this
    if (!entries.size) return Bun.build(config)
    const packages: BunPlugin = {
      name: 'fyrqo:dev-packages',
      setup(build) {
        // These imports and no others, as in a production build (`leaveOut`).
        build.onResolve({ filter: exactly(imports) }, (args) => {
          try {
            const path = Bun.resolveSync(args.path, args.resolveDir)
            if (entries.has(path)) return { path, external: true }
          } catch {
            // Leave aliases, virtual modules and diagnostics to the bundler.
          }
        })
      },
    }
    const known = imports.size
    const result = await Bun.build({ ...config, plugins: [...(config.plugins ?? []), packages] })
    // An edit can name an entry point in another way (`pkg/index.js` for `pkg`): it is the same instance too.
    for (const path of importsOf(result.metafile?.inputs ?? {}, entries)) imports.add(path)
    return imports.size === known ? result : this.bundle(config)
  }
}
