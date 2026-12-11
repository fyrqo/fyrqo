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
  budgets: { clientJs: 8 },
})
