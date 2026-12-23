import { defineConfig } from 'fyrqo/config'

export default defineConfig({
  i18n: {
    source: 'en',
    locales: ['en', 'fr'],
    scripts: ['src/navigation.ts'],
    content: [
      {
        include: 'src/cards/*.json',
        fields: ['items.*.title'],
        routes: ['/catalog', '/catalog/**'],
      },
    ],
  },
})
