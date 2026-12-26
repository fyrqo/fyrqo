/**
 * Compiles what `scripts/rust-same.ts` gives it with the compiler of the checkout that this file is in, and writes what
 * came out: the Rust, or the refusal. The other checkout does the same with the same input.
 *
 *   bun scripts/rust-same-collect.ts <input.json> <output.json>
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ResolvedConfig } from '../packages/fyrqo/src/cli/config.ts'
import { writeRustCrate } from '../packages/fyrqo/src/cli/rust.ts'
import { loadServices } from '../packages/fyrqo/src/cli/service-run.ts'
import { emitModule, PortableError, scanModule } from '../packages/fyrqo/src/compiler/rust/index.ts'
import type { Example } from '../packages/fyrqo/src/compiler/targets/rule.ts'
import { compileExample } from '../packages/fyrqo/test/compiler/rule-examples.ts'

export interface Input {
  /** Folders of whole apps, by the name they are reported under. */
  apps: Record<string, string>
  /** The code that shows each rule. */
  examples: Record<string, Example>
  /** Modules of their own. */
  modules: Record<string, string>
}

/** What each thing compiled to, by its name. */
export type Results = Record<string, string>

/** A refusal as it is compared: the rule, the place and the text. */
export const said = (error: unknown): string => {
  if (!(error instanceof PortableError)) return `failed: ${error}`
  const { rule, file, line, column, reason } = error
  return `refused: ${rule.about}\nat ${file}:${line}:${column}\n${reason}`
}

function outcome(compile: () => string): string {
  try {
    return compile()
  } catch (error) {
    return said(error)
  }
}

/** The Rust of a file that imports nothing. */
const moduleText = (source: string): string =>
  emitModule(scanModule('/v/values.ts', 'values.ts', source), { resolve: () => undefined })

/** An app as `fyrqo build` compiles it, with what the build says of it. */
async function appText(config: ResolvedConfig): Promise<string> {
  const genDir = mkdtempSync(join(tmpdir(), 'fyrqo-same-'))
  const notes: string[] = []
  try {
    const own = { ...config, rust: { ...config.rust, genDir } }
    await writeRustCrate(own, (note) => notes.push(note), {})
    const code = readFileSync(join(genDir, 'src/app.rs'), 'utf8')
    return `${notes.join('\n')}\n${code}`
  } catch (error) {
    return said(error)
  } finally {
    rmSync(genDir, { recursive: true, force: true })
  }
}

/**
 * An app and its services, each with JavaScript beside the program where the build allows it, and without. Those that
 * run as TypeScript are compiled as if they asked for Rust. In the rest of a config the runtime changes nothing.
 */
async function compileApp(name: string, root: string, results: Results): Promise<void> {
  const { app, services } = await loadServices(root, 'production')
  for (const config of services.length > 0 ? services : [app]) {
    const label = config.service ? `${name}, service ${config.service.name}` : name
    const backend = { ...config.backend, runtime: 'rust' as const }
    for (const javascript of ['beside', 'refuse'] as const) {
      const text = await appText({ ...config, backend: { ...backend, javascript } })
      results[`${label}, JavaScript: ${javascript}`] = text.replaceAll(root, '')
    }
  }
}

/** Everything in `input`, compiled. */
export async function collect({ apps, examples, modules }: Input): Promise<Results> {
  const results: Results = {}
  for (const [name, root] of Object.entries(apps)) await compileApp(name, root, results)
  for (const [name, example] of Object.entries(examples))
    results[name] = outcome(() => compileExample(example))
  for (const [name, source] of Object.entries(modules))
    results[name] = outcome(() => moduleText(source))
  return results
}

if (import.meta.main) {
  const [from, to] = process.argv.slice(2)
  if (!from || !to) throw new Error('usage: bun scripts/rust-same-collect.ts <input> <output>')
  const input: Input = JSON.parse(readFileSync(from, 'utf8'))
  writeFileSync(to, JSON.stringify(await collect(input)))
}
