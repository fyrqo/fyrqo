---
"fyrqo": patch
---

Changes (Languages): prerendered pages with `routing: 'query'` or `'none'` keep their address in every language. Before,
a reader of Spanish who opened `/about` was moved to `/about.es.html`. The language switch did not change
the page there, the reload after it ended on a 404, and so did that link for readers of another language.

- The address stays `/about`. The language switch, a reload, links and shared links work, on Fyrqo's
  servers and on static hosts, with and without the client router. An old link to `/about.es.html` opens the
  page in the reader's language.
- Fyrqo's own servers (Bun, Node, Deno and Rust) send the file in the reader's language. The address, the
  cookie and `Accept-Language` decide as for a rendered page, and the response has the same `Vary`. Before,
  they sent the source's file to everybody.
- With `none`, `setLocale` adds no entry to the browser's history: the address is the same.
- The 404 page of a static export built with the Rust runtime has no language script any more.

**What to do:** nothing in most apps. A CDN in front of Fyrqo's server has to respect `Vary` for these pages, as
it does for rendered ones. If you wrote the hash of the language script into a Content-Security-Policy
yourself, write the new one: the script changed.
