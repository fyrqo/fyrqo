import { staticAdapter } from 'fyrqo/adapters/static'
import { defineConfig } from 'fyrqo/config'

export default defineConfig({
  adapter: staticAdapter(),
  app: { lang: 'en' },
  budgets: { clientJs: 0 },
  // Two widths keep the example's build quick; `public` images are looked up by path.
  images: { widths: [480, 960], public: ['photos/*'] },
})
