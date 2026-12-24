/**
 * The head script of a prerendered page whose languages share its address (`staticLocaleScript` bundles it): opens the
 * file in the reader's language before the first paint. The address stays the page's own (`<html data-fyrqo-page>`), so
 * that a reload, a copied link and the language switch start from there.
 */

import { chooseFile, type FileRules, fileName } from './choose.ts'

declare const __FYRQO_I18N_FILES__: FileRules
/** How long the page is hidden until the file is there, at most (`preferences.guardTimeout`). */
declare const __FYRQO_GUARD__: number

const root = document.documentElement
const page = root.dataset.fyrqoPage
if (page) {
  delete root.dataset.fyrqoPage
  const { pathname, search, hash } = location
  const rules = __FYRQO_I18N_FILES__
  const [address, code] = chooseFile(rules, page, search)
  if (code === root.lang) {
    if (code !== rules.source && pathname !== page)
      history.replaceState(history.state, '', page + search + hash)
  } else if (fileName(pathname) !== fileName(address)) {
    // (Else the file is not what its name says. It stays: no loop.)
    root.style.visibility = 'hidden'
    setTimeout(() => {
      root.style.visibility = ''
    }, __FYRQO_GUARD__)
    location.replace(address + search + hash)
  }
}
