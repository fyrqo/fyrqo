/**
 * A prerendered page in the reader's language, where all languages share one address (`query` and `none` routing) and
 * the file that came is in another. Loaded by the first page that needs it.
 */

import { NAV_HEADER } from '#config/defaults-navigation'
import { trustedHTML } from '#dom/trusted'

/** Puts the page at `address` in the place of `next`, if it is there and in `code`. */
export async function openFile(next: Document, address: string, code: string): Promise<void> {
  const res = await fetch(address, { headers: { accept: 'text/html', [NAV_HEADER]: '1' } })
  if (!res.ok) return
  const { documentElement } = new DOMParser().parseFromString(
    trustedHTML(await res.text()),
    'text/html',
  )
  if (documentElement.lang !== code) return
  next.documentElement.remove()
  next.append(documentElement)
}
