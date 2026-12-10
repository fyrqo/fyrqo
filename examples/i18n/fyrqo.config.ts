import { defineConfig } from 'fyrqo/config'

export default defineConfig({
  // English in the code; Spanish and Arabic from src/locales/*.po. `/about`, `/es/about`, `/ar/about`.
  i18n: {
    source: 'en',
    locales: ['en', 'es', 'ar'],
    site: 'https://i18n.example.com',
  },
  budgets: { clientJs: 8 },
})
