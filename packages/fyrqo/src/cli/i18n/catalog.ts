/** A locale's catalog on disk: where it is, how it is read and the text it is written as. */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ResolvedI18n } from '../config.ts'
import { pluralFormsHeader } from './plural.ts'
import { type PoFile, parseJsonCatalog, parsePo, writeJsonCatalog, writePo } from './po.ts'

/** A text file, without the byte order mark that some editors put first. */
export const readText = (file: string): string => new TextDecoder().decode(readFileSync(file))

/** The catalog file of a locale. */
export const catalogFile = (i18n: ResolvedI18n, locale: string): string =>
  join(i18n.dir, `${locale}.${i18n.format}`)

/** Reads a locale's catalog (empty when there is none yet). */
export function readCatalog(i18n: ResolvedI18n, locale: string): PoFile {
  const file = catalogFile(i18n, locale)
  if (!existsSync(file)) return { header: [], entries: [] }
  const text = readText(file)
  return i18n.format === 'json' ? parseJsonCatalog(text, file) : parsePo(text, file)
}

/** A catalog as its file holds it. */
export const catalogText = (i18n: ResolvedI18n, file: PoFile): string =>
  i18n.format === 'json' ? writeJsonCatalog(file) : writePo(file)

/** The header of a locale's catalog. */
export function catalogHeader(
  locale: string,
  old: [string, string][] = [],
  pluralLocale = locale,
): [string, string][] {
  const fixed: [string, string][] = [
    ['Content-Type', 'text/plain; charset=UTF-8'],
    ['Language', locale],
    ['Plural-Forms', pluralFormsHeader(pluralLocale)],
  ]
  const names = new Set(fixed.map(([k]) => k))
  return [...fixed, ...old.filter(([k]) => !names.has(k))]
}
