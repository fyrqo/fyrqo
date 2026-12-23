---
'fyrqo': patch
---

Changes (Requests): `fetch` in server code passes every option on to the platform's `fetch`, on the TypeScript runtime. Until now it used only `method`, `headers`, `body` and `signal` and dropped the others without a word.

- `redirect: 'manual'` gives you the redirect itself, and `redirect: 'error'` fails on one. Both were followed.
- The host's own options work: `proxy`, `tls` and `unix` on Bun, `dispatcher` on Node, `cf` on Cloudflare.
- `integrity` is checked, on Bun too, on the answer the call ends with. Cloudflare still refuses this option. `cache`, `credentials`, `keepalive`, `mode` and `referrer` do what they do on the host.
- A `FormData` body arrives with the right `boundary`: the other side could not read the form. An async iterable works as a body on Node. A stream no longer gets the type `text/plain`.
- On Node, the reason of a failed call is in `error.cause` itself (`error.cause.code` is `ECONNREFUSED`), as on Bun. It was one level deeper, in `error.cause.cause`.

**What to do:** search your server code for `fetch` calls with options that did nothing so far. A call with `redirect: 'manual'` now gets the 302 and not the page behind it, a call with `proxy` now goes through the proxy, and a wrong `integrity` hash now fails. If your code reads the reason of a failed call on Node, read `error.cause.code`, not `error.cause.cause.code`.

On both runtimes a redirect whose `Location` holds UTF-8 characters that are not percent-encoded goes to the right address.
