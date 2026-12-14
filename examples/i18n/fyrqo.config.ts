import { defineConfig } from 'fyrqo/config'

export default defineConfig({
  // English in the code; Spanish and Arabic from src/locales/*.po. `/about`, `/es/about`, `/ar/about`.
  i18n: {
    source: 'en',
    locales: ['en', 'es', 'ar'],
    site: 'https://i18n.example.com',
  },
  // The build's files (island code, CSS, catalog chunks) under `/assets/` instead of the default `/_fyrqo/`.
  assetsPrefix: '/assets/',
  // The client router is about 6 KB of it (it was 5.4 KB until the record boundary fixes of 2026-12-12). 8.5 KB until
  // navigation ran an inline module once per text (RFC 0017, a leak of about 1 KB per navigation in Chromium): +56 B.
  budgets: { clientJs: 8.6 },
})
