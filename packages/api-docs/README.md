# @fyrqo/api-docs

The API reference page for Fyrqo apps, rendered from the OpenAPI 3.2 document and styled with Prismora:
- endpoints grouped by tag, with search
- schemas as expandable trees, and examples
- code samples (curl, `fetch`, the typed client)
- a "Try it" panel, the page's only JavaScript

You normally don't import this package. Turn the page on in `fyrqo.config.ts`; it is off by default, and when off it adds no route, code or output:

```ts
export default defineConfig({
  api: {
    openapi: { enabled: true, info: { title: 'Notes API', version: '1.0.0' } },
    docs: { enabled: { dev: true, production: false }, tryIt: true },
  },
})
```

To render the page yourself, for example to host it elsewhere:

```ts
import { renderApiDocs } from '@fyrqo/api-docs'

const html = renderApiDocs(openApiDocument, { title: 'Notes API', theme: { mode: 'system' } })
```

Docs: https://fyrqo.com/docs/openapi
