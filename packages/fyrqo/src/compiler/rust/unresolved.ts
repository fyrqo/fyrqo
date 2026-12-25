/** Why the Rust build has no module for a file: it is JavaScript, or it has another name. */
import { existsSync, statSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { JS_EXTENSIONS } from '#config/defaults'
import type { Refusal } from '../targets/rule.ts'
import { MODULES } from './rules/modules.ts'

const isFile = (path: string): boolean => existsSync(path) && statSync(path).isFile()

/** What is said of the JavaScript `file`, which the code calls `name`; `undefined` for any other file. */
export function javaScript(file: string, name = basename(file)): Refusal | undefined {
  const ending = JS_EXTENSIONS.find((x) => file.endsWith(x))
  return (
    ending &&
    MODULES.javascript(
      `"${name}" is JavaScript, and the Rust build compiles TypeScript only: rename the file to \`${ending === '.jsx' ? '.tsx' : '.ts'}\`.`,
    )
  )
}

/** Why `import … from source` in `from` gives no module, where a file of the app is the reason. */
export function unresolved(from: string, source: string): Refusal | undefined {
  if (!source.startsWith('.')) return undefined
  const path = resolve(dirname(from), source)
  const found = ['', ...JS_EXTENSIONS].map((x) => path + x).find(isFile)
  if (found)
    return (
      javaScript(found, source) ??
      (/\.[mc]ts$/.test(found)
        ? MODULES.unresolved(
            `"${source}": the Rust build compiles \`.ts\` and \`.tsx\` files. Give the file one of these endings.`,
          )
        : undefined)
    )
  // TypeScript lets an import name what the file would be compiled to.
  const written = ['.ts', '.tsx'].map((x) => path.replace(/\.jsx?$/, x)).find(isFile)
  return written === undefined
    ? undefined
    : MODULES.unresolved(
        `There is no "${source}", only \`${basename(written)}\`: write that name in the import.`,
      )
}
