/**
 * One operation (or webhook) on the page: its heading with method, path, status and permalink; its lifecycle banner;
 * what it needs (security), how often it may be called (`x-rate-limit`) and how it is cached; its parameters, body and
 * responses from the schema with examples; then its code samples and the "Try it" form.
 */
import { record } from '#config/guards'
import { deref } from '#openapi/types'
import { badge, banner } from './lifecycle.ts'
import type { Json, Lifecycle, Model, Operation } from './model.ts'
import { paramExample, type SampleKind, samples } from './samples.ts'
import { count, mediaExample, rules, tree, typeLabel } from './schema.ts'
import { esc, jsonBlock, prose } from './text.ts'
import { tryForm } from './try.ts'

/** What an operation's page part needs from the options. */
export interface OperationContext {
  model: Model
  kinds: readonly SampleKind[]
  base: string
  tryIt: boolean
  clientName: string | undefined
}

/** How a security scheme is used, in words. */
export function schemeText(s: Json | undefined): string {
  if (!s) return 'an undeclared scheme'
  const scheme = String(s.scheme ?? '').toLowerCase()
  switch (s.type) {
    case 'http':
      return scheme === 'bearer'
        ? `bearer token${s.bearerFormat ? ` (${esc(s.bearerFormat)})` : ''}`
        : `HTTP ${esc(scheme || 'auth')}`
    case 'apiKey':
      return `API key in the ${esc(s.in ?? 'header')} <code>${esc(s.name)}</code>`
    case 'oauth2':
      return 'OAuth 2 token'
    case 'openIdConnect':
      return 'OpenID Connect token'
    case 'mutualTLS':
      return 'a client certificate (mutual TLS)'
  }
  return esc(s.type)
}

/** The security an operation needs: any one of its requirements, each naming one or more schemes. */
function securityText(model: Model, o: Operation): string {
  const declared = Array.isArray(o.op.security) || Array.isArray(model.doc.security)
  if (o.security.length === 0 || o.security.some((r) => Object.keys(r).length === 0))
    return declared ? 'none' : ''
  return o.security
    .map((req) =>
      Object.entries(req)
        .map(([name, scopes]) => {
          const list =
            Array.isArray(scopes) && scopes.length ? ` (scopes: ${scopes.map(esc).join(', ')})` : ''
          return `<strong>${esc(name)}</strong>: ${schemeText(model.schemes[name])}${list}`
        })
        .join(' and '),
    )
    .join(' <em>or</em> ')
}

const KEYS: Record<string, string> = {
  ip: 'per client address',
  session: 'per session',
  global: 'for everyone',
}

/** The facts of an operation: security, rate limit, `Cache-Control`, id. */
function facts(model: Model, o: Operation): string {
  const rows: [string, string][] = []
  const security = securityText(model, o)
  if (security) rows.push(['Auth', security])
  const limit = record(o.op['x-rate-limit'])
  if (limit && typeof limit.limit === 'number' && typeof limit.window === 'number')
    rows.push([
      'Rate limit',
      `${count(limit.limit, 'request')} per ${limit.window} s${typeof limit.key === 'string' ? ` ${esc(KEYS[limit.key] ?? `per ${limit.key}`)}` : ''}`,
    ])
  if (o.byHeader && model.versionHeader)
    rows.push([
      'Version',
      `${esc(o.byHeader.value)}, also as <code>${esc(model.versionHeader)}: ${esc(o.byHeader.value)}</code> at <code>${esc(o.byHeader.path)}</code>`,
    ])
  const cache = cacheControl(model.doc, o.op)
  if (cache) rows.push(['Cache', `<code>Cache-Control: ${esc(cache)}</code>`])
  if (typeof o.op.operationId === 'string')
    rows.push(['Operation id', `<code>${esc(o.op.operationId)}</code>`])
  if (!rows.length) return ''
  return `<dl class="fq-facts">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`
}

/** `Cache-Control` of the success answers, as the document shows it (an example or a default). */
function cacheControl(doc: Json, op: Json): string | undefined {
  for (const [code, raw] of Object.entries(record(op.responses) ?? {})) {
    if (!/^2|default/.test(code)) continue
    const headers = record(deref(doc, raw)?.headers) ?? {}
    const entry = Object.entries(headers).find(([k]) => k.toLowerCase() === 'cache-control')
    const h = deref(doc, entry?.[1])
    const value = h?.example ?? record(h?.schema)?.example ?? record(h?.schema)?.default
    if (typeof value === 'string') return value
  }
  return undefined
}

/** The parameters as a list: name, where, type, required, rules, description and example. */
function parameters(model: Model, o: Operation): string {
  if (o.params.length === 0) return ''
  const rows = o.params.map((p) => {
    const schema = deref(model.doc, p.schema)
    const r = rules(schema).filter((x) => !x.startsWith('e.g.'))
    const ex = paramExample(model.doc, p)
    return `<li><div class="fq-ph"><code class="fq-name">${esc(p.name)}</code> <span class="fq-in">${esc(p.in)}</span> <span class="fq-type">${typeLabel(model.doc, p.schema)}</span>${p.required === true ? ' <span class="fq-req">required</span>' : ''}${p.deprecated === true ? badge('deprecated') : ''}</div>${prose(p.description, 'fq-desc')}${r.length ? `<p class="fq-rules">${esc(r.join(' · '))}</p>` : ''}${ex === null || ex === undefined ? '' : `<p class="fq-rules">Example: <code>${esc(typeof ex === 'string' ? ex : JSON.stringify(ex))}</code></p>`}</li>`
  })
  return `<h4 class="fq-label">Parameters</h4><ul class="fq-params">${rows.join('')}</ul>`
}

/**
 * Media types by their schema, in order: the types that share one (JSON and the app's codecs, RFC 0031 §6) are shown
 * once, named together.
 */
function bySchema(content: Json): { types: string[]; media: Json }[] {
  const groups: { key: string; types: string[]; media: Json }[] = []
  for (const [type, raw] of Object.entries(content)) {
    const media = record(raw) ?? {}
    const key = JSON.stringify(media.schema ?? null)
    const same = groups.find((g) => g.key === key)
    if (same) same.types.push(type)
    else groups.push({ key, types: [type], media })
  }
  return groups
}

/** The request body: each schema with the media types it is sent as, its fields and an example. */
function body(model: Model, o: Operation): string {
  const b = deref(model.doc, o.op.requestBody)
  if (!b) return ''
  return bySchema(record(b.content) ?? {})
    .map(({ types, media }) => {
      return `<h4 class="fq-label">Request body <small>${esc(types.join(' · '))}${b.required === true ? ' · required' : ''}</small></h4>${prose(b.description, 'fq-desc')}<p class="fq-type">${typeLabel(model.doc, media.schema)}</p>${tree(model.doc, media.schema)}<details class="fq-ex"><summary>Example</summary><pre><code>${jsonBlock(mediaExample(model.doc, media))}</code></pre></details>`
    })
    .join('')
}

/** A response's headers: name, type and description. */
function responseHeaders(doc: Json, headers: Json): string {
  const rows = Object.entries(headers).map(([name, raw]) => {
    const h = deref(doc, raw) ?? {}
    return `<li><code class="fq-name">${esc(name)}</code> <span class="fq-type">${typeLabel(doc, h.schema)}</span>${prose(h.description, 'fq-desc')}</li>`
  })
  return rows.length
    ? `<p class="fq-of">Headers</p><ul class="fq-params">${rows.join('')}</ul>`
    : ''
}

/** The responses, success first open: status, description, headers, fields and an example. */
function responses(model: Model, o: Operation): string {
  const entries = Object.entries(record(o.op.responses) ?? {}).sort(([a], [b]) =>
    a.localeCompare(b),
  )
  if (!entries.length) return ''
  const items = entries.map(([code, raw]) => {
    const r = deref(model.doc, raw) ?? {}
    const content = Object.entries(record(r.content) ?? {})
    const first = content[0]
    const media = record(first?.[1])
    const cls = /^[1-5]/.test(code) ? code[0] : 'd'
    // Every type it may come in (JSON and the codecs' when the server writes data by `Accept`).
    const types = content.map(([t]) => t).join(' · ')
    return `<details class="fq-res"${/^2/.test(code) ? ' open' : ''}><summary><span class="fq-code fq-c${cls}">${esc(code)}</span> ${esc(r.description ?? '')}${first ? ` <small>${esc(types)}</small>` : ''}</summary>${responseHeaders(model.doc, record(r.headers) ?? {})}${media ? `<p class="fq-type">${typeLabel(model.doc, media.schema)}</p>${tree(model.doc, media.schema, 0, false)}<pre><code>${jsonBlock(mediaExample(model.doc, media))}</code></pre>` : ''}</details>`
  })
  return `<h4 class="fq-label">Responses</h4>${items.join('')}`
}

/** The words a search matches an operation by. */
export function searchText(o: Operation): string {
  const tags = Array.isArray(o.op.tags) ? o.op.tags.join(' ') : ''
  return `${o.method} ${o.path} ${String(o.op.summary ?? '')} ${String(o.op.operationId ?? '')} ${tags} ${o.group.join(' ')} ${o.life.status}`.toLowerCase()
}

/** One operation, or a webhook (`webhook`: named by its event, with no "Try it"). */
export function operation(
  ctx: OperationContext,
  o: Operation,
  level: number,
  webhook = false,
  groupLife?: Lifecycle,
): string {
  const { model } = ctx
  const op = o.op
  const h = `h${Math.min(level, 6)}`
  // A webhook's "path" is its event name.
  const title = o.path
  const label = `${webhook ? 'event' : o.method.toUpperCase()} ${title}`
  // A status its group's banner already says needs no banner of its own.
  const same =
    groupLife?.status === o.life.status && !o.life.since && !o.life.sunset && !o.life.successor
  const attrs = `id="${esc(o.id)}" data-search="${esc(`${webhook ? 'webhook ' : ''}${searchText(o)}`)}" data-status="${o.life.status}"${o.version ? ` data-version="${esc(o.version)}"` : ''}`
  const code = webhook
    ? ''
    : `${samples(model, o, ctx.kinds, ctx.base, ctx.clientName)}${ctx.tryIt ? tryForm(model, o) : ''}`
  return `<section class="fq-op${o.life.status === 'live' ? '' : ` fq-op-${o.life.status}`}" ${attrs} aria-labelledby="${esc(o.id)}-h">
<div class="fq-op-doc">
<${h} class="fq-op-h" id="${esc(o.id)}-h"><span class="fq-m fq-m-${esc(o.method)}">${webhook ? 'EVENT' : esc(o.method.toUpperCase())}</span> <code class="fq-path">${esc(title)}</code>${badge(o.life.status)}<a class="fq-perma" href="#${esc(o.id)}" aria-label="Link to ${esc(label)}">#</a></${h}>
${op.summary ? `<p class="fq-sum">${esc(op.summary)}</p>` : ''}${same ? '' : banner(o.life, model.ops)}${prose(op.description)}${facts(model, o)}
${parameters(model, o)}${body(model, o)}${responses(model, o)}
</div>${code ? `<div class="fq-op-code">${code}</div>` : ''}
</section>`
}
