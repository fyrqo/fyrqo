/**
 * Which file of a prerendered page its reader gets, where all languages share one address (`query` and `none`
 * routing): `about.es.html` beside `about.html`. The head script of those pages (`open-file.ts`), the client router and
 * the language switch (`files.ts`) all ask here, so that a link, Back and a reload show the same.
 */

import { type MatchOptions, matchRange, namesCrawler } from './resolve.ts'

/** What the choice reads of `i18n` (the build writes it: `fileRules`). */
export interface FileRules extends MatchOptions {
  source: string
  codes: readonly string[]
  /** The pages with rules of their own: the path, as an expression, and the languages if not all. */
  pages: readonly (readonly [path: string, codes?: readonly string[] | undefined])[]
  /** The query parameter and the cookie that name a language. */
  param?: string
  cookie?: string
  /** The cookie and the browser's languages, in the order of `i18n.detect`. */
  detect: readonly ('cookie' | 'header')[]
  /** Who is not asked for the browser's languages (`i18n.crawlers`). */
  crawlers: readonly string[]
}

/**
 * The address of the file of `page` in the reader's language, and that language: chosen as a server does
 * (`resolveLocale`).
 */
export function chooseFile(
  rules: FileRules,
  page: string,
  search: string,
): [address: string, code: string] {
  const { source, param, cookie } = rules
  const own = rules.pages.find(([path]) => new RegExp(path).test(page))?.[1]
  const codes = own ? rules.codes.filter((c) => own.includes(c)) : rules.codes
  const known = (code: string | null | undefined): string | undefined =>
    code && codes.includes(code) ? code : undefined
  let code = param && known(new URLSearchParams(search).get(param))
  for (const from of rules.detect)
    code ||= from === 'cookie' ? known(cookie && savedIn(cookie)) : preferred(codes, rules)
  code ||= known(source) ?? codes[0] ?? source
  // (`staticPages` wrote it by this name.)
  return [code === source ? page : `${page.replace(/\/$/, '') || '/index'}.${code}.html`, code]
}

/** What names the file at `path`, which hosts answer with and without `.html`. */
export const fileName = (path: string): string => path.replace(/(\.html)?\/?$/, '') || '/index'

function savedIn(cookie: string): string | undefined {
  try {
    // (Refused in a frame without an origin.)
    const saved = document.cookie.split(/;\s*/).find((c) => c.startsWith(`${cookie}=`))
    return saved && decodeURIComponent(saved.slice(cookie.length + 1))
  } catch {
    return
  }
}

function preferred(codes: readonly string[], rules: FileRules): string | undefined {
  // (A search engine that runs scripts has to find the page that a server sends it at this address.)
  if (namesCrawler(navigator.userAgent, rules.crawlers)) return
  for (const tag of navigator.languages) {
    const code = matchRange(tag, codes, rules)
    if (code) return code
  }
  return
}
