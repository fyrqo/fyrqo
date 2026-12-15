---
'fyrqo': minor
---

A script inventory and change reports (RFC 0018, PCI DSS 4.0 requirements 6.4.3 and 11.6.1). `fyrqo build` writes
`dist/security/scripts.json`: every script each route's pages can run (inline ones by the `sha256-…` the CSP lists,
files by URL with the `sha384-…` SRI checks), why it is there, and the security headers each path gets. With
`security.report` (on in the strict preset), both runtimes compare each HTML page with it after the response, by
content and never by nonce, and report a script or security header that differs once per route and process: to
`securityReport` in `src/hooks.ts`, to a URL (`report: 'https://…'`, a JSON `POST`), or to the console. The response is
never held or changed. `security.scripts` lists the app's own scripts with why. See
[Headers & security](https://www.fyrqo.com/docs/security#script-inventory-and-change-reports).
