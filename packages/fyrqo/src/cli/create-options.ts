/** Keep starter flags, interactive choices and the project schema in agreement. */
export const ADAPTERS = [
  'bun',
  'static',
  'cloudflare',
  'rust',
  'node',
  'deno',
  'vercel',
  'netlify',
  'aws-lambda',
] as const
export const TYPE_SOURCES = ['contracts', 'routes', 'none'] as const
export const SCHEMAS = ['fyrqo', 'zod', 'valibot', 'arktype', 'typebox', 'none'] as const
export const EXTRAS = [
  'i18n',
  'pwa',
  'api-docs',
  'channel',
  'store',
  'sessions',
  'prismora',
] as const

/** Generator choices have no effect on routing, deployment or the client runtime. */
export interface CreateOptions {
  types?: (typeof TYPE_SOURCES)[number]
  schema?: (typeof SCHEMAS)[number]
  apiDir?: string
  contractsDir?: string
  contractsPackage?: string
  templates?: Record<string, string>
}

export function checkCreate(options: CreateOptions) {
  const { types, schema, apiDir, contractsDir, contractsPackage } = options
  if (types && schema && (types === 'none') !== (schema === 'none'))
    throw new Error('[fyrqo] create.types and create.schema must agree on "none"')
  if (contractsPackage && contractsDir !== undefined)
    throw new Error('[fyrqo] Choose create.contractsDir or create.contractsPackage')
  if (
    contractsPackage !== undefined &&
    !/^(?:@[a-z0-9][a-z0-9-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(contractsPackage)
  )
    throw new Error('[fyrqo] create.contractsPackage needs a workspace package name')
  for (const [key, value] of Object.entries({ apiDir, contractsDir })) {
    if (value === undefined || (key === 'apiDir' && value === '')) continue
    if (value.split('/').some((part) => !/^[A-Za-z0-9_-]+$/.test(part)))
      throw new Error(`[fyrqo] create.${key} needs a relative directory inside the project`)
  }
}
