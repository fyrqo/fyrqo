import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Options, Project } from './options.ts'

/** Starter parts are read from the package, never the project being modified. */
export function render(part: string, data: Record<string, string> = {}) {
  const template = readFileSync(join(import.meta.dir, '..', 'templates', part + '.tpl'), 'utf8')
  return template.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => {
    const value = data[name]
    if (value === undefined) throw new Error(`Missing ${name} for ${part}`)
    return value
  })
}

export const CLOUDFLARE_DEV = { wrangler: '^4', '@cloudflare/workers-types': '^5' }

/** Browsers offer to install an app only when it has an icon. The starter's is drawn by a tool of the app's own. */
export const PWA_ICON = 'public/favicon.svg'
export const ICON_DEV = { '@resvg/resvg-wasm': '^2' }

export function appStyles(theme: boolean) {
  return (
    render(theme ? 'extras/prismora.css' : 'app/default.css') +
    '\n' +
    readFileSync(join(import.meta.dir, '..', 'template/src/app.css'), 'utf8')
  )
}

type Schema = Project['schema']

/** Only requested integrations enter package.json. */
export const libraries: Record<Schema | 'prismora', Record<string, string>> = {
  fyrqo: {},
  none: {},
  zod: { zod: '^4' },
  valibot: { valibot: '^1', '@valibot/to-json-schema': '^1' },
  arktype: { arktype: '^2' },
  typebox: { '@sinclair/typebox': '^0.34' },
  prismora: { '@prismora/elements': '^0.15.0 || ^0.16.0' },
}

/** The Trusted Types policies that Prismora's elements write their HTML through: Lit's and their own. */
export const PRISMORA_POLICIES = ['lit-html', 'prismora']

export function adapterName(host: Options['adapter']) {
  return host === 'aws-lambda' ? 'awsLambdaAdapter' : host + 'Adapter'
}

export function extraOptions(extra: string, locales?: string) {
  switch (extra) {
    case 'i18n':
      return {
        name: 'i18n',
        value: `{ source: 'en', locales: ['en', 'es']${locales ? ', dir: ' + JSON.stringify(locales) : ''} }`,
      }
    case 'pwa':
      return { name: 'pwa', value: '{}' }
    default:
      return undefined
  }
}

export function pluginsFor(extra: string) {
  if (extra === 'sessions') return ['sessions']
  if (extra === 'api-docs') return ['openapi', 'apiDocs']
  return []
}

function moduleText(imports: string[], content: string[]) {
  return render('endpoint/module.ts', {
    imports: imports.join('\n'),
    content: content.join('\n').trimEnd(),
  })
}

interface Endpoint {
  id: string
  methods: string[]
  types: Project['types']
  schema: Schema
  specifier: string
  hello?: boolean
  crate?: string
}

function responseSchema(schema: Schema, hello: boolean) {
  if (schema === 'none') return { provider: '', shape: '' }
  const [provider, shape] = render(
    'schema/' + schema,
    hello
      ? { field: 'message', type: 'string', title: 'String' }
      : { field: 'ok', type: 'boolean', title: 'Boolean' },
  ).split('\n')
  if (!provider || !shape) throw new Error('Incomplete schema template')
  return { provider, shape }
}

/** A shared plan for new starters and existing apps. The caller resolves the destination paths. */
export function endpoint(o: Endpoint) {
  const { id, methods, types } = o
  const { provider, shape: inline } = responseSchema(o.schema, o.hello === true)
  const shape = inline && methods.length > 1 ? 'Result' : inline
  const declaration = shape === inline ? [] : [`const Result = ${inline}\n`]
  const imports = ["import { json } from 'fyrqo/server'"]
  const contracts: string[] = types === 'contracts' ? declaration : []
  const handlers: string[] = types === 'routes' ? declaration : []
  if (o.crate) imports.unshift(render('endpoint/native.ts', { crate: o.crate }).trim())
  if (types === 'contracts') {
    // Relative imports also compile in apps without allowImportingTsExtensions.
    // Workspace subpaths must keep the name the package exports.
    const specifier = o.specifier.startsWith('.') ? o.specifier.replace(/\.ts$/, '') : o.specifier
    imports.unshift("import { implement } from 'fyrqo/openapi'")
    imports.push(
      `import { ${methods.map((v) => v + 'Contract').join(', ')} } from ${JSON.stringify(specifier)}`,
    )
  } else if (types === 'routes') imports.unshift("import { route } from 'fyrqo/openapi'", provider)
  for (const verb of methods) {
    const echo = o.hello && verb === 'POST'
    const spec = `${echo ? `body: ${shape}, ` : ''}responses: { 200: ${shape} }`
    const data = echo
      ? 'body'
      : o.crate
        ? "{ message: await greet('world') }"
        : o.hello
          ? "{ message: 'Hello' }"
          : '{ ok: true }'
    const values = {
      verb,
      id,
      spec,
      data,
      args: echo ? '_ctx, { body }' : '',
      async: o.crate ? 'async ' : '',
    }
    if (types === 'contracts') contracts.push(render('endpoint/contract.ts', values))
    const part = types === 'contracts' ? 'implementation' : types === 'routes' ? 'local' : 'plain'
    handlers.push(render(`endpoint/${part}.ts`, values))
  }
  const handler = moduleText(imports, handlers)
  if (!contracts.length) return { handler }
  const contract = moduleText(["import { contract } from 'fyrqo/openapi'", provider], contracts)
  if (o.hello) return { handler, contract }
  const test = moduleText(
    [
      "import { expect, test } from 'bun:test'",
      "import { createContext } from 'fyrqo/test'",
      `import { ${methods.join(', ')} } from './+server'`,
    ],
    methods.map((verb) => render('endpoint/test.ts', { verb, id })),
  )
  return { handler, contract, test }
}
