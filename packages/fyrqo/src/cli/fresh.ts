import { readFileSync } from 'node:fs'
import { dirname, isAbsolute, relative, sep } from 'node:path'

let generation = 0

/** Two edits can finish in the same millisecond. Never reuse the previous config or build. */
export function freshModule(file: string) {
  return `${file}?fyrqo=${++generation}`
}

/** Whether the import `path`, found at `file`, is the app's code. Another package of the workspace is not. */
export const isOwnImport = (path: string, file: string, root: string): boolean =>
  /^[.#]/.test(path) || isAbsolute(path) || !relative(root, file).startsWith('..')

/** Local static imports for dev config watching and island catalog selection, without evaluating a module. */
export function importClosure(entry: string, root: string, workspace = false): string[] {
  const seen = new Set<string>()
  const transpiler = new Bun.Transpiler({ loader: 'tsx' })
  const visit = (file: string): void => {
    const rel = relative(root, file)
    if (!workspace && (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`))) return
    if (seen.has(file) || file.split(sep).includes('node_modules') || !isAbsolute(file)) return
    seen.add(file)
    if (!/\.[cm]?[jt]sx?$/.test(file)) return
    let imports: { path: string }[]
    try {
      imports = transpiler.scanImports(readFileSync(file, 'utf8'))
    } catch {
      return
    }
    for (const i of imports) {
      // Package imports and tsconfig paths can lead to app code too.
      try {
        const dep = Bun.resolveSync(i.path, dirname(file))
        if (!workspace || isOwnImport(i.path, dep, root)) visit(dep)
      } catch {
        // unresolvable: the bundler reports it
      }
    }
  }
  visit(entry)
  return [...seen]
}
