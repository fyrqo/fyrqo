import { defineConfig } from 'fyrqo/config'

export default defineConfig({
  // English in the code; Spanish, French and Arabic from src/locales/*.po. `/about`, `/es/about`, `/ar/about`.
  i18n: {
    source: 'en',
    locales: ['en', 'es', 'ar', 'fr'],
    scripts: ['src/content.ts'],
    ship: 'approved',
    site: 'https://i18n.example.com',
  },
  // The build's files (island code, CSS, catalog chunks) under `/assets/` instead of the default `/_fyrqo/`.
  assetsPrefix: '/assets/',
  // Exercise bounded hints on the load-time controls and keep their locale catalogs separate.
  app: { islands: { sharedPreloadBytes: 8192 } },
  // The client router is about 6 KB of it (it was 5.4 KB until the record boundary fixes of 2026-12-12). 8.5 KB until
  // navigation ran an inline module once per text (RFC 0017, a leak of about 1 KB per navigation in Chromium): +56 B.
  // 8.6 KB until a custom element the router starts again keeps the boxes it sits in scrolled: +97 B, 8.63 KB.
  // Bounded client navigation and locale-aware loading placeholders, 9.16 KB with Brotli.
  // 9.2 KB until an island that starts kept what the server and the visitor put there: +0.38 KB, 9.54 KB.
  // 9.6 KB until a page change kept what is the visitor's (an island whose children change, a custom element of a layout,
  // a form that got no answer) and showed no page from before a change: +0.81 KB, 10.35 KB.
  // 10.5 KB until that was right in more cases (what is open over the page, children in another order): 10.52 KB.
  // 10.6 KB until a page change left alone what is not the page's (the focus, what other scripts add, files): 11.03 KB.
  // 11.1 KB until an island started in a task of its own and moved rows kept what a visitor typed in them: 11.21 KB.
  // 11.3 KB until the names of the files, which each release changes, decided whether it fits: 11.29 to 11.31 KB.
  budgets: { clientJs: 11.5 },
})
