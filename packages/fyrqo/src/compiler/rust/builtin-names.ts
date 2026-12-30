/** Which names of Fyrqo's modules the emitter knows. */

const FYRQO_SOURCES = new Set([
  'fyrqo',
  '@fyrqo/core',
  'fyrqo/server',
  '@fyrqo/server',
  'fyrqo/store',
  '@fyrqo/store',
  // `href` (and the client navigation functions, which fail as not portable).
  'fyrqo/navigation',
  'fyrqo/router',
  '@fyrqo/router',
])

/** `s`, `Problem`, `route`…: describe endpoints; only `problem()` runs in handlers. */
const OPENAPI_SOURCES = new Set([
  'fyrqo/openapi',
  '@fyrqo/openapi',
  'fyrqo/realtime',
  '@fyrqo/realtime',
])

/** The name of what Fyrqo exports as `imported`, in the emitter's table of them. */
export function builtinName(source: string, imported: string): string | undefined {
  if (FYRQO_SOURCES.has(source)) return imported
  if (OPENAPI_SOURCES.has(source)) return imported === 'problem' ? 'problem' : `openapi.${imported}`
  const area = /^@?fyrqo\/(fmt|image|i18n)$/.exec(source)?.[1]
  return area && `${area}.${imported}`
}
