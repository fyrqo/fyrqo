/**
 * Code samples for an operation: `curl`, `fetch` and the typed `createClient` of `fyrqo/client`, with example values
 * for its parameters and body, and its credential as a placeholder (`$TOKEN`). The base URL is a `<span>` the
 * environment switcher rewrites.
 */
import { record } from '#config/guards'
import { deref } from '#openapi/types'
import type { Json, Model, Operation } from './model.ts'
import { mediaExample, sample } from './schema.ts'
import { esc } from './text.ts'

export type SampleKind = 'curl' | 'fetch' | 'client'

/** Where the base URL goes in a sample's text before it is escaped. */
const BASE = '\u0001base\u0001'
/** The methods `createClient` has a call for. */
const CLIENT_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete'])

/** A parameter's example: its own, its first named one, else one from its schema. */
export function paramExample(doc: Json, p: Json): unknown {
  if ('example' in p) return p.example
  const first = deref(doc, Object.values(record(p.examples) ?? {})[0])
  if (first && 'value' in first) return first.value
  return sample(doc, p.schema)
}

const text = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v))
const quote = (s: string): string => `'${s.replace(/'/g, "'\\''")}'`
const js = (s: string): string => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`

/** The JSON-like request body of an operation: its media type and example. */
export function requestBody(
  doc: Json,
  o: Operation,
): { type: string; value: unknown; json: boolean } | undefined {
  const body = deref(doc, o.op.requestBody)
  const content = record(body?.content) ?? {}
  const type = Object.keys(content).find((t) => /json/i.test(t)) ?? Object.keys(content)[0]
  const media = type === undefined ? undefined : record(content[type])
  if (type === undefined || !media) return undefined
  return { type, value: mediaExample(doc, media), json: /json/i.test(type) }
}

/** What a sample sends: the path filled in, query, headers and the credential's place. */
interface Parts {
  path: string
  query: [string, string][]
  headers: [string, string][]
  basic: boolean
  /** The credential placeholders (`$BEARER`): shell and template variables, never quoted as text. */
  secrets: string[]
}

function parts(model: Model, o: Operation): Parts {
  let path = o.path
  const query: [string, string][] = []
  const headers: [string, string][] = []
  for (const p of o.params) {
    const value = text(paramExample(model.doc, p))
    if (p.in === 'path') path = path.replaceAll(`{${String(p.name)}}`, encodeURIComponent(value))
    else if (p.required === true && p.in === 'query') query.push([String(p.name), value])
    else if (p.required === true && p.in === 'header') headers.push([String(p.name), value])
  }
  let basic = false
  const secrets: string[] = []
  for (const name of Object.keys(o.security[0] ?? {})) {
    const s = model.schemes[name]
    const placeholder = `$${name.replace(/\W+/g, '_').toUpperCase()}`
    if (!s) continue
    secrets.push(placeholder)
    if (s.type === 'apiKey' && s.in === 'query') query.push([String(s.name), placeholder])
    else if (s.type === 'apiKey' && s.in === 'cookie')
      headers.push(['Cookie', `${String(s.name)}=${placeholder}`])
    else if (s.type === 'apiKey') headers.push([String(s.name), placeholder])
    else if (s.type === 'http' && String(s.scheme).toLowerCase() === 'basic') basic = true
    else if (s.type !== 'mutualTLS')
      headers.push([
        'Authorization',
        `${s.type === 'http' ? cap(String(s.scheme ?? 'bearer')) : 'Bearer'} ${placeholder}`,
      ])
  }
  return { path, query, headers, basic, secrets }
}

const secret = (p: Parts, v: string): boolean => p.secrets.some((s) => v.includes(s))

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)

const queryString = (q: [string, string][]): string =>
  q.length
    ? `?${q.map(([k, v]) => `${encodeURIComponent(k)}=${/^\$[A-Z\d_]+$/.test(v) ? v : encodeURIComponent(v)}`).join('&')}`
    : ''

function curl(o: Operation, p: Parts, body: ReturnType<typeof requestBody>): string {
  const lines = [
    `curl -X ${o.method.toUpperCase()} ${quote(`${BASE}${p.path}${queryString(p.query)}`)}`,
  ]
  if (p.basic) lines.push('-u "$USERNAME:$PASSWORD"')
  for (const [k, v] of p.headers)
    lines.push(`-H ${secret(p, v) ? `"${k}: ${v}"` : quote(`${k}: ${v}`)}`)
  if (body) {
    lines.push(`-H ${quote(`content-type: ${body.type}`)}`)
    lines.push(
      body.json ? `-d ${quote(JSON.stringify(body.value, null, 2))}` : '--data-binary @body',
    )
  }
  return lines.join(' \\\n  ')
}

function fetchSample(o: Operation, p: Parts, body: ReturnType<typeof requestBody>): string {
  const headers = p.headers.map(
    ([k, v]) =>
      `    ${js(k)}: ${secret(p, v) ? `\`${v.replace(/\$([A-Z0-9_]+)/g, (_, n: string) => `\${${n}}`)}\`` : js(v)},`,
  )
  if (p.basic) headers.push(`    authorization: \`Basic \${btoa(\`\${USERNAME}:\${PASSWORD}\`)}\`,`)
  if (body) headers.push(`    'content-type': ${js(body.type)},`)
  const init = [`  method: '${o.method.toUpperCase()}',`]
  if (headers.length) init.push(`  headers: {\n${headers.join('\n')}\n  },`)
  if (body?.json)
    init.push(
      `  body: JSON.stringify(${JSON.stringify(body.value, null, 2).replace(/\n/g, '\n  ')}),`,
    )
  return `const res = await fetch(${js(`${BASE}${p.path}${queryString(p.query)}`)}, {\n${init.join('\n')}\n})\nconst data = await res.json()`
}

function clientSample(model: Model, o: Operation, name: string | undefined): string {
  const args: string[] = []
  const byIn = (where: string) =>
    o.params
      .filter((p) => p.in === where && (where === 'path' || p.required === true))
      .map(
        (p) => `${JSON.stringify(String(p.name))}: ${JSON.stringify(paramExample(model.doc, p))}`,
      )
  const params = byIn('path')
  const query = byIn('query')
  if (params.length) args.push(`params: { ${params.join(', ')} }`)
  if (query.length) args.push(`query: { ${query.join(', ')} }`)
  const body = requestBody(model.doc, o)
  if (body?.json) args.push(`body: ${JSON.stringify(body.value, null, 2).replace(/\n/g, '\n  ')}`)
  const typed = name ? `<Clients[${js(name)}]>` : ''
  const imports = name ? 'createClient, type Clients' : 'createClient'
  return `import { ${imports} } from 'fyrqo/client'\n\nconst api = createClient${typed}({ baseUrl: ${js(BASE)} })\nconst data = await api.${o.method}(${js(o.path)}${args.length ? `, {\n  ${args.join(',\n  ')},\n}` : ''})`
}

/** The samples as tabs (exclusive `<details>`), each with a copy button the script shows. */
export function samples(
  model: Model,
  o: Operation,
  kinds: readonly SampleKind[],
  base: string,
  clientName: string | undefined,
): string {
  const p = parts(model, o)
  const body = requestBody(model.doc, o)
  const out: [string, string][] = []
  for (const kind of kinds) {
    if (kind === 'curl') out.push(['curl', curl(o, p, body)])
    if (kind === 'fetch') out.push(['fetch', fetchSample(o, p, body)])
    if (kind === 'client' && CLIENT_METHODS.has(o.method))
      out.push(['client', clientSample(model, o, clientName)])
  }
  if (out.length === 0) return ''
  const baseHtml = `<span class="fq-base">${esc(base)}</span>`
  return `<div class="fq-samples" role="group" aria-label="Code samples">${out
    .map(
      ([label, code], i) =>
        `<details${i === 0 ? ' open' : ''} name="s-${esc(o.id)}"><summary>${label}</summary><div class="fq-snip"><button type="button" class="fq-copy" hidden>Copy</button><pre><code>${esc(code).replaceAll(esc(BASE), baseHtml)}</code></pre></div></details>`,
    )
    .join('')}</div>`
}
