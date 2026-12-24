/**
 * A prerendered page in the reader's language, where all languages share one address (`query` and `none` routing). A
 * host that serves files answers with the source's, and a page fetched ahead can be from before a switch. Only in the
 * client router and the language switch of such an app.
 */

import { parsePage } from '#dom/trusted'
import { chooseFile, type FileRules } from './choose.ts'

declare const __FYRQO_I18N_FILES__: FileRules

/** What came from an address, with its text if it is a page. */
interface Answer {
  res: Response
  html?: string
}

/**
 * Puts the file in the reader's language in the place of `next`, the page that came from `url`, if that is in another.
 * `load` asks for it as for every page. Gives the headers of that file, for `ready`: it is another answer, which says
 * for itself what may run in it.
 */
export async function readersPage(
  next: Document,
  url: URL,
  load: (address: string) => Promise<Answer>,
): Promise<Headers | undefined> {
  const { lang, dataset } = next.documentElement
  if (!dataset.fyrqoPage) return
  const [address, code] = chooseFile(__FYRQO_I18N_FILES__, dataset.fyrqoPage, url.search)
  if (code === lang) return
  const { res, html } = await load(address)
  if (!res.ok || html === undefined) return
  const { documentElement } = parsePage(html)
  // (A file that is not what its name says, or a server that knows better: the reader's country.)
  if (documentElement.lang !== code) return
  next.documentElement.remove()
  next.append(documentElement)
  return res.headers
}
