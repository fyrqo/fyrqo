---
"fyrqo": minor
---

Choose unprefixed language entry points with `i18n.neutralPaths`, inspect the winning
detector with `resolveLocale(...).matched` and optionally save country matches with
`i18n.persistCountry`. Use `localeHandler` for an edge host or opt into a bundled
Cloudflare Pages Worker and route list with `staticAdapter({ localeWorker: true })`.
