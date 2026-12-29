import type { Spec } from '#config'
import * as d from '#config/all-defaults'
import { str } from './schema-fields.ts'
import { perStage } from './schema-server.ts'

export const apiOptions: Record<string, Spec> = {
  bindings: {
    type: 'record',
    doc: 'Objects in `ctx.platform.env`, by name (`{ DB: "./src/db.ts" }`): each is the export of that name of a package or of a file of the app. `fyrqo sync` types them.',
    of: { type: 'string', doc: 'A package, or a file from the root (`./src/db.ts`).' },
  },
  api: {
    type: 'object',
    doc: 'OpenAPI document and API reference page (both off unless enabled).',
    keys: {
      base: {
        type: 'string',
        doc: 'Serves every endpoint under this prefix without moving its folder (`/v1`). Pages stay where their folders put them.',
      },
      implements: {
        type: 'array',
        of: { type: 'string' },
        doc: 'Contract packages or local OpenAPI files checked at build time, even when the API document is private. A breaking change fails the build.',
      },
      validateResponses: perStage(
        { type: 'boolean' },
        "Check each endpoint's answer against the schema its `responses` declare for the status: a JSON body that doesn't match becomes a 500 problem naming the operation and the fields. Also what channels send, against their contract. Both runtimes.",
        { dev: d.API_VALIDATE_RESPONSES_DEV, production: d.API_VALIDATE_RESPONSES },
      ),
      security: {
        type: 'record',
        of: { type: 'object', keys: {}, open: true },
        doc: "Security schemes by name (OpenAPI Security Scheme objects): the document's `components.securitySchemes`, and the names `route({ security })` takes. With `securityCheck: 'enforce'`, such a route answers 401 with `WWW-Authenticate` when the credential is missing from where the scheme says; verifying it is the app's. Both runtimes.",
      },
      defaultSecurity: {
        type: 'array',
        of: { type: 'string' },
        doc: "The schemes of every endpoint whose `route()` names none (the document's `security`); `security: []` opens one. Both runtimes.",
      },
      securityCheck: {
        type: 'enum',
        values: ['enforce', 'document'],
        doc: "What a route's `security` does: `document` only puts the schemes in the document and the typed client, and checking the credential is the app's; `enforce` also answers 401 with `WWW-Authenticate` when the credential is missing. Both runtimes.",
        default: d.API_SECURITY_CHECK,
      },
      version: {
        type: 'object',
        doc: 'Versions picked by a request header as well as by path: the header names the folder an endpoint is answered from. Both runtimes.',
        keys: {
          header: { type: 'string', doc: 'The request header (`Api-Version`).' },
          path: str(
            "Where a version's endpoints are, below `base`; `{version}` is the header's value.",
            d.API_VERSION_PATH,
          ),
          default: { type: 'string', doc: 'The version of a request without the header.' },
        },
      },
      toJsonSchema: {
        type: 'any',
        doc: "A function that turns another library's schema into JSON Schema, for the document and the Rust runtime, when the library has no Standard JSON Schema of its own.",
      },
      webhooks: {
        type: 'record',
        doc: "The webhooks the app sends, by event name: the document's `webhooks`, each with its payload's schema. Sign deliveries with `sign()` from `fyrqo/server`.",
        of: {
          type: 'object',
          keys: {
            payload: {
              type: 'any',
              doc: "The JSON body's schema: `s.*`, JSON Schema, or another library's.",
            },
            summary: { type: 'string', doc: 'One line.' },
            description: { type: 'string', doc: 'Markdown.' },
            tags: { type: 'array', of: { type: 'string' }, doc: 'Tags.' },
            operationId: {
              type: 'string',
              doc: 'Default: the event name in camel case (`order.paid` → `orderPaid`).',
            },
            deprecated: { type: 'boolean', doc: 'Marked deprecated.' },
          },
        },
      },
      openapi: {
        type: 'object',
        doc: 'The OpenAPI 3.2 document. Use `openapi()` from `fyrqo/plugins`. This key works until 1.0.',
        keys: {
          enabled: perStage({ type: 'boolean' }, 'Generate the document.', d.OPENAPI_ENABLED),
          serve: perStage(
            { type: 'boolean' },
            'Serve it over HTTP (else only written at build time). No guard and no `before` hook runs for it: if it needs auth, check its path in `handle`.',
            d.OPENAPI_SERVE,
          ),
          path: str('Where it is served.', d.OPENAPI_PATH),
          output: { type: 'string', doc: 'Also write it to this file at build time.' },
          info: {
            type: 'object',
            keys: {},
            open: true,
            doc: '`info` (title, version, description, contact, license). Default: package.json.',
          },
          servers: {
            type: 'array',
            of: { type: 'object', keys: {}, open: true },
            doc: '`servers`.',
          },
          security: {
            type: 'record',
            of: { type: 'object', keys: {}, open: true },
            doc: '`components.securitySchemes`.',
          },
          include: {
            type: 'array',
            of: { type: 'string' },
            doc: 'Path globs or tags to include.',
          },
          exclude: {
            type: 'array',
            of: { type: 'string' },
            doc: 'Path globs or tags to leave out.',
          },
        },
      },
      docs: {
        type: 'object',
        doc: 'The API reference page. Use `apiDocs()` from `fyrqo/plugins`. This key works until 1.0.',
        keys: {
          enabled: perStage(
            { type: 'boolean' },
            'Serve the page. No guard and no `before` hook runs for it: if it needs auth, check its path in `handle`.',
            d.API_DOCS_ENABLED,
          ),
          path: str('Where it is served.', d.API_DOCS_PATH),
          title: { type: 'string', doc: 'Page title. Default: `info.title`.' },
          logo: { type: 'string', doc: 'Logo URL.' },
          favicon: { type: 'string', doc: 'Favicon URL.' },
          tryIt: perStage({ type: 'boolean' }, 'The "Try it" panel.', d.API_DOCS_TRY_IT),
          codeSamples: {
            type: 'array',
            of: { type: 'enum', values: ['curl', 'fetch', 'client'] },
            doc: 'Code samples per operation, in this order.',
            default: d.API_DOCS_CODE_SAMPLES,
          },
          groups: {
            type: 'enum',
            values: ['folders', 'tags', 'paths'],
            doc: "How operations that name no group (`route({ group })`, `export const docs`) are grouped: by route folder, or by tag (OpenAPI 3.2 `parent` nests tags). `'paths'` is `'folders'`.",
            default: d.API_DOCS_GROUPS,
          },
          theme: {
            type: 'object',
            doc: 'How the page looks.',
            keys: {
              mode: {
                type: 'enum',
                values: ['system', 'light', 'dark'],
                doc: '`system` follows the OS, with a toggle; `light` or `dark` fixes it.',
              },
              accent: { type: 'string', doc: 'Accent color (any CSS color).' },
              stylesheet: {
                type: 'string',
                doc: 'A stylesheet URL linked after the page CSS (a Prismora theme, your brand).',
              },
              css: { type: 'string', doc: 'CSS inlined after the page CSS.' },
            },
          },
          clients: {
            type: 'array',
            of: { type: 'string' },
            doc: 'Names in `clients` whose documents get a reference page too, at `<path>/<name>`, with a service switcher on every page.',
          },
          staticExport: {
            type: 'object',
            doc: 'Write the page as static HTML at build time.',
            keys: {
              enabled: { type: 'boolean', doc: 'Write it.' },
              out: str('File, relative to the output directory.', d.API_DOCS_STATIC_OUT),
            },
          },
        },
      },
    },
  },
}
