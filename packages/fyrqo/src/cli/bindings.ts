/** `bindings` of the config (RFC 0051): which module each comes from, its line in the server's entry, and its type. */
import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { writeIfChanged } from '#config/fs'
import { importPath } from '#router/scan'
import type { ResolvedConfig } from './config.ts'

/** A name that a module can export and `ctx.platform.env.<name>` can read. */
const NAME = /^[A-Za-z_$][\w$]*$/

/** `bindings` with each file of the app made absolute. A package stays as it is written. */
export function resolveBindings(
  root: string,
  bindings: Record<string, string> | undefined,
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, from] of Object.entries(bindings ?? {})) {
    if (!NAME.test(name))
      throw new Error(
        `[fyrqo] bindings: "${name}" can't name a binding: it is an export of its module, and \`ctx.platform.env.<name>\` reads it.`,
      )
    out[name] = from.startsWith('.') || isAbsolute(from) ? resolve(root, from) : from
  }
  return out
}

/**
 * The Cloudflare bindings `fyrqo sync` recorded (`.fyrqo/cloudflare/bindings.json`, name → kind),
 * so compiled `platform.env.X` calls know what X is.
 */
export function cloudflareBindings(workDir: string): Record<string, string> | undefined {
  const file = join(workDir, 'cloudflare', 'bindings.json')
  if (!existsSync(file)) return undefined
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined
  return Object.fromEntries(
    Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === 'string'),
  )
}

/** Fails where a name of `bindings` is that of a binding in the Worker's own config too: `worker` has their kinds. */
export function refuseTwice(
  bindings: Record<string, string>,
  worker: Readonly<Record<string, string>> | undefined,
): void {
  const name = Object.keys(bindings).find((of) => worker?.[of] !== undefined)
  if (name)
    throw new Error(
      `[fyrqo] \`${name}\` is in \`bindings\` and in the Worker's own config. \`ctx.platform.env.${name}\` can be only one of them: give one another name.`,
    )
}

/** Where a module of `bindings` is, as a file in `dir` imports it. */
const from = (dir: string, module: string): string =>
  isAbsolute(module) ? importPath(dir, module) : module

/** What the server's entry has of them: the lines of `imports`, and the object that `withBindings` takes. */
export function bindingsEntry(
  bindings: Record<string, string>,
  genDir: string,
): { imports: string[]; object: string } {
  const entries = Object.entries(bindings)
  for (const [name, module] of entries)
    if (isAbsolute(module) && !existsSync(module))
      throw new Error(`[fyrqo] bindings.${name}: there is no file ${module}.`)
  return {
    imports: entries.map(
      ([name, module], i) =>
        `import { ${name} as binding${i} } from ${JSON.stringify(from(genDir, module))}`,
    ),
    object: `{ ${entries.map(([name], i) => `${name}: binding${i}`).join(', ')} }`,
  }
}

const WITH_BINDINGS = "import { withBindings } from '@fyrqo/server'"

/** The same for the entry of the whole app: what stands `before` and `after` the call that makes its handler. */
export function boundApp(
  bindings: Record<string, string>,
  genDir: string,
): { imports: string[]; before: string; after: string } {
  if (Object.keys(bindings).length === 0) return { imports: [], before: '', after: '' }
  const { imports, object } = bindingsEntry(bindings, genDir)
  return {
    imports: [...imports, WITH_BINDINGS],
    before: 'withBindings(',
    after: `, ${object})`,
  }
}

/** The text of `types/bindings.d.ts`: `ctx.platform.env.<name>` has the type of the module's export. */
export const bindingTypes = (
  outDir: string,
  bindings: Record<string, string>,
): string => `// Written by fyrqo from \`bindings\` in the config. Do not edit.
export {}

declare module 'fyrqo/router' {
  interface BindingRegistry {${Object.entries(bindings)
    .map(
      ([name, module]) =>
        `\n    ${name}: typeof import(${JSON.stringify(from(outDir, module))})[${JSON.stringify(name)}]`,
    )
    .join('')}
  }
}
`

/** Writes `types/bindings.d.ts` in the work folder. On Cloudflare, the names have to differ from those of the Worker. */
export function writeBindingTypes({
  workDir,
  bindings,
  adapter,
}: Pick<ResolvedConfig, 'workDir' | 'bindings' | 'adapter'>): void {
  if (adapter?.name.endsWith('cloudflare')) refuseTwice(bindings, cloudflareBindings(workDir))
  const outDir = join(workDir, 'types')
  writeIfChanged(join(outDir, 'bindings.d.ts'), bindingTypes(outDir, bindings))
}
