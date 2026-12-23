import { readFileSync } from 'node:fs'
import { parseSync } from 'oxc-parser'

const parsed = (file: string) => parseSync(file, readFileSync(file, 'utf8'))

/**
 * Which of `names` a module may export, read from its source without running it. With an `export *` it might be each
 * of them, and so it might in a file the parser cannot read to its end.
 */
export function mayExport(file: string, names: readonly string[]): string[] {
  const { module, errors } = parsed(file)
  const entries = module.staticExports.flatMap((e) => e.entries)
  if (errors.length > 0 || entries.some((e) => String(e.exportName.kind) === 'None'))
    return [...names]
  return names.filter((name) => entries.some((e) => !e.isType && e.exportName.name === name))
}

/** Whether a module may have a default export: what `mayExport` tells of names (an `export *` never brings one). */
export function mayHaveDefault(file: string): boolean {
  const { module, errors } = parsed(file)
  const entries = module.staticExports.flatMap((e) => e.entries)
  const isDefault = ({ exportName: { kind, name } }: (typeof entries)[number]): boolean =>
    String(kind) === 'Default' || name === 'default'
  return errors.length > 0 || entries.some((e) => !e.isType && isDefault(e))
}

/** What the parser says of a module it cannot read. */
export const syntaxError = (file: string): string | undefined => parsed(file).errors[0]?.message
