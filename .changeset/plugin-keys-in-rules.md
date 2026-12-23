---
'fyrqo': patch
---

`rules` in `fyrqo.config.ts` takes the keys of your plugins: `rules: { '/shop/**': { tenant: 'eu' } }`. Until now the config refused them as unknown options, though a route file could set them. `defineConfig` knows the keys of the plugins it lists, with their types. A service that leaves a plugin out (`excludePlugins`) inherits the rules without its key.
