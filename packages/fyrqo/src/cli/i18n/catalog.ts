/** A locale's catalog on disk: where it is, how it is read and the text it is written as. */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ResolvedI18n } from '../config.ts'
import { formOrder, pluralFormsHeader } from './plural.ts'
import { type PoFile, parseJsonCatalog, parsePo, writeJsonCatalog, writePo } from './po.ts'

/** A text file, without the byte order mark that some editors put first. */
export const readText = (file: string): string => new TextDecoder().decode(readFileSync(file))

/** The catalog file of a locale. */
export const catalogFile = (i18n: ResolvedI18n, locale: string): string =>
  join(i18n.dir, `${locale}.${i18n.format}`)

/** A catalog's text. In another encoding its letters could not be read, and the next build writes the file again. */
function utf8(file: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(file))
  } catch {
    throw new SyntaxError(`${file}: This catalog is not UTF-8. Save it as UTF-8.`)
  }
}

/** Reads a locale's catalog (empty when there is none yet). */
export function readCatalog(i18n: ResolvedI18n, locale: string): PoFile {
  const file = catalogFile(i18n, locale)
  if (!existsSync(file)) return { header: [], entries: [] }
  const text = utf8(file)
  const catalog = i18n.format === 'json' ? parseJsonCatalog(text, file) : parsePo(text, file)
  return inOwnOrder(catalog, i18n.metadata[locale]?.pluralLocale ?? locale, file)
}

/**
 * A catalog with its plural forms in the order of the locale's own categories. In a file of another tool the
 * `Plural-Forms` header says which number takes which form.
 */
function inOwnOrder(file: PoFile, locale: string, path: string): PoFile {
  const own = pluralFormsHeader(locale)
  const theirs = file.header.find(([name]) => name === 'Plural-Forms')?.[1]
  if (!theirs || theirs === own || !file.entries.some((e) => e.msgid_plural !== undefined))
    return file
  let forms: ReturnType<typeof formOrder>
  try {
    forms = formOrder(theirs, locale)
  } catch (error) {
    throw new SyntaxError(
      `${path}: Cannot read its header "Plural-Forms: ${theirs}" (${error instanceof Error ? error.message : error}). The one for ${locale} is "${own}".`,
    )
  }
  if (!forms) return file
  const { count, order } = forms
  return {
    ...file,
    header: file.header.map(([name, value]) => [name, name === 'Plural-Forms' ? own : value]),
    entries: file.entries.map((e) =>
      // Another number of forms than the header says: they are read in the locale's order.
      e.msgid_plural === undefined || e.msgstr.length !== count
        ? e
        : { ...e, msgstr: order.map((form) => e.msgstr[form] ?? '') },
    ),
  }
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
