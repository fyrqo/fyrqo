/**
 * The island loader of an app with the client router. It notes what the server sent for each custom element, and for its
 * shadow root, before the code of an island can define it: the router tells by it what the server changes from page to
 * page, and may start later than the islands (while the page still arrives, say).
 */
import './loader.ts'
import type { Marked, Noted } from './morph.ts'

// (The outlet is no element of the app: it is around the page, and its markup would be all of that.)
for (const el of document.querySelectorAll<Noted>(':not(:defined,fyrqo-outlet)')) {
  el.$$html ??= el.outerHTML
  el.$$root ??= el.shadowRoot?.innerHTML
}

// What is here is the page's. An island can start before the router, and add to it or take a part out of itself. (On a
// page that comes later the router has noted it.)
const page: Marked = document.body
if (!page.$$tag) {
  page.$$tag = document.importNode(document.body)
  for (const el of document.querySelectorAll<Element & Marked>('*')) el.$$page = el.parentElement
}
